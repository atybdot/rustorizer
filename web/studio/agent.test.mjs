import assert from "node:assert/strict";
import { Blob, File } from "node:buffer";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
const studioScript = scripts[scripts.length - 1];
const clone = (value) => JSON.parse(JSON.stringify(value));

function makeElement(id, tag = "div") {
  const classes = new Set();
  const listeners = new Map();
  return {
    id,
    tagName: tag.toUpperCase(),
    textContent: "",
    innerHTML: "",
    value: "",
    checked: false,
    disabled: false,
    children: [],
    style: { setProperty() {}, background: "" },
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) classes.add(name);
        else classes.delete(name);
      },
      contains(name) { return classes.has(name); },
      set(names) { classes.clear(); names.forEach((name) => classes.add(name)); },
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    appendChild(child) { this.children.push(child); return child; },
    remove() {},
    select() {},
    click() {},
    setAttribute(name, value) { this[name] = String(value); },
    getAttribute(name) { return this[name] ?? null; },
    getBoundingClientRect() { return { width: 100, height: 100, left: 0, top: 0 }; },
    setPointerCapture() {},
  };
}

function createStudio({
  fetchHandler,
  workerHandler,
  navigatorModelContext = null,
  documentModelContext = null,
  imageWidth = 8,
  imageHeight = 6,
} = {}) {
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };

  const defaults = {
    modelSel: { value: "clipart" },
    algoSel: { value: "overlap" },
    overlapRange: { value: "2" },
    roundnessRange: { value: "5" },
    tolRange: { value: "20" },
    minAreaNum: { value: "5" },
    deAaSel: { value: "smart" },
    noiseSel: { value: "off" },
    gradSel: { value: "auto" },
    budgetNum: { value: "" },
    rmBgChk: { checked: false },
    circleChk: { checked: true },
    emitCircleChk: { checked: true },
    mrfChk: { checked: true },
    accentChk: { checked: true },
    up2Chk: { checked: false },
    pbnChk: { checked: false },
    xrayChk: { checked: false },
    xmlChk: { checked: true },
    runBtn: { textContent: "Run" },
  };
  for (const [id, props] of Object.entries(defaults)) Object.assign(getEl(id), props);
  getEl("svgLoading").classList.set(["stage-loading", "hidden"]);

  const root = makeElement("html");
  root.setAttribute("data-theme", "light");

  const document = {
    documentElement: root,
    body: makeElement("body"),
    modelContext: documentModelContext,
    getElementById: getEl,
    querySelectorAll: () => [],
    createElement: (tag) => makeElement("created-" + tag, tag),
    createTextNode: (text) => ({ textContent: text }),
    execCommand: () => true,
  };

  const healthResponse = async () => ({
    ok: true,
    json: async () => ({ status: "ok", version: "test" }),
  });
  let currentFetch = fetchHandler || (async (url) => {
    if (url === "/health") return healthResponse();
    throw new Error("unexpected fetch: " + url);
  });

  let currentWorkerHandler = workerHandler || ((op, payload) => {
    if (op === "palettes") {
      return payload.map((count) => Array.from({ length: count }, (_, i) => `#00000${i % 10}`));
    }
    return {
      document: {
        svg: `<svg data-tolerance="${payload.tolerance}"></svg>`,
        width: 8,
        height: 6,
        layers: [{ paths: [{ segment_count: 1 }] }],
      },
      colors: [{ fill: "#000000", area_pct: 100 }],
      detected_category: "flat_graphic",
      timings: { total_ms: 0 },
    };
  });

  class FakeWorker {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      this.terminated = false;
    }
    postMessage(message) {
      setTimeout(() => {
        if (message.type === "init") {
          this.onmessage?.({ data: { type: "ready" } });
          return;
        }
        try {
          const result = currentWorkerHandler(message.op, message.payload, message.image);
          this.onmessage?.({ data: { id: message.id, op: message.op, result } });
        } catch (error) {
          this.onmessage?.({ data: { id: message.id, op: message.op, error: error.message } });
        }
      }, 0);
    }
    terminate() { this.terminated = true; }
  }

  class FakeImage {
    constructor() {
      this.onload = null;
      this.onerror = null;
      this.naturalWidth = imageWidth;
      this.naturalHeight = imageHeight;
    }
    set src(value) {
      this._src = value;
      setTimeout(() => this.onload?.(), 0);
    }
    get src() { return this._src; }
  }

  const revoked = [];
  class BrowserURL extends URL {
    static createObjectURL() { return `blob:test/${Math.random().toString(36).slice(2)}`; }
    static revokeObjectURL(url) { revoked.push(url); }
  }

  const navigator = {
    clipboard: { writeText: async () => {} },
    modelContext: navigatorModelContext,
  };

  const sandbox = {
    console,
    document,
    navigator,
    location: { pathname: "/studio/", href: "https://example.test/studio/" },
    fetch: (...args) => currentFetch(...args),
    Worker: FakeWorker,
    Image: FakeImage,
    URL: BrowserURL,
    Blob,
    File,
    FormData,
    AbortController,
    TextEncoder,
    TextDecoder,
    performance,
    btoa: globalThis.btoa || ((value) => Buffer.from(value, "binary").toString("base64")),
    atob: globalThis.atob || ((value) => Buffer.from(value, "base64").toString("binary")),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    innerWidth: 1440,
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
  };
  sandbox.window = sandbox;
  const context = vm.createContext(sandbox);
  vm.runInContext("globalThis.window = globalThis;", context);

  vm.runInContext(
    `${studioScript}\n;globalThis.__exports = {
      state, el, agentSettingsFrom, applyAgentSettings, currentAgentSettings, SETTINGS_SCHEMA,
      AGENT_TOOLS, AGENT_PRESETS, STUDIO_PRESETS, AGENT_SVG_INLINE_LIMIT, AGENT_SVG_FULL_LIMIT,
      clearStudio, computePalettes, loadAgentImage, vectorizeFile, setFile, queueAgentRun,
      registerAgentTools, summarizeResult, agentVectorizeResponse
    };`,
    context,
    { filename: "studio-inline.js" }
  );

  return {
    sandbox,
    exp: sandbox.__exports,
    getEl,
    revoked,
    ready: new Promise((resolve) => setTimeout(resolve, 0)),
    setFetchHandler(handler) { currentFetch = handler; },
    setWorkerHandler(handler) { currentWorkerHandler = handler; },
  };
}

const fakeFile = (name = "image.png", type = "image/png", bytes = [1, 2, 3]) =>
  new File([new Uint8Array(bytes)], name, { type });

const vectorizeResult = (overrides = {}) => ({
  document: {
    svg: "<svg><path d=\"M0 0\"/></svg>",
    width: 8,
    height: 6,
    layers: [{ paths: [{ segment_count: 1 }] }],
  },
  colors: [{ fill: "#000000", area_pct: 100 }],
  detected_category: "flat_graphic",
  timings: { total_ms: 0 },
  ...overrides,
});

test("settings schema and controls stay in parity", () => {
  const studio = createStudio();
  const { exp } = studio;
  const schemaKeys = Object.keys(exp.SETTINGS_SCHEMA);
  const currentKeys = Object.keys(exp.currentAgentSettings());

  for (const key of currentKeys) {
    assert.ok(schemaKeys.includes(key), `missing schema key ${key}`);
  }
  for (const key of schemaKeys) {
    if (key === "preset") continue;
    assert.ok(currentKeys.includes(key), `missing state key ${key}`);
  }

  let seed = 0x2f6e2b1;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const valueFor = (schema) => {
    if (schema.enum) return schema.enum[Math.floor(rand() * schema.enum.length)];
    if (schema.type === "boolean") return rand() < 0.5;
    const min = schema.minimum ?? 0;
    const max = Math.min(schema.maximum ?? min + 100, min + 100);
    if (schema.type === "integer") return min + Math.floor(rand() * (max - min + 1));
    if (schema.type === "number") return Math.round((min + rand() * (max - min)) * 10) / 10;
    throw new Error("unhandled schema type");
  };

  for (let i = 0; i < 200; i++) {
    const input = {};
    for (const key of schemaKeys) {
      if (key === "preset") continue;
      if (rand() < 0.6) input[key] = valueFor(exp.SETTINGS_SCHEMA[key]);
    }
    const parsed = exp.agentSettingsFrom(input);
    assert.deepEqual(clone(parsed), input);
    exp.applyAgentSettings(parsed);
    const current = exp.currentAgentSettings();
    for (const [key, value] of Object.entries(parsed)) {
      assert.deepEqual(clone(current[key]), value, `round-trip mismatch for ${key}`);
    }
  }

  for (const preset of exp.AGENT_PRESETS) {
    exp.applyAgentSettings({ preset });
    const current = exp.currentAgentSettings();
    const p = exp.STUDIO_PRESETS[preset];
    assert.equal(current.model, p.model);
    assert.equal(current.algorithm, p.algo);
    assert.equal(current.overlap_px, p.overlap);
    assert.equal(current.tolerance, p.tol);
    assert.equal(current.min_area, p.minArea);
    assert.equal(current.deantialiasing, p.deAa);
    assert.equal(current.noise_reduction, p.noise);
    assert.equal(current.gradient_fit, p.grad);
    assert.equal(current.mrf_denoise, p.mrf);
  }
  exp.applyAgentSettings({ preset: "photo", tolerance: 55 });
  assert.equal(exp.currentAgentSettings().tolerance, 55);

  for (const [key, schema] of Object.entries(exp.SETTINGS_SCHEMA)) {
    if (schema.type === "boolean") {
      assert.throws(() => exp.agentSettingsFrom({ [key]: 1 }), new RegExp(key));
      assert.throws(() => exp.agentSettingsFrom({ [key]: "true" }), new RegExp(key));
    }
    if (schema.enum) {
      assert.throws(() => exp.agentSettingsFrom({ [key]: "not-a-value" }));
    }
  }
  assert.equal(exp.agentSettingsFrom({ min_area: 5.5 }).min_area, 5.5);
  assert.throws(() => exp.agentSettingsFrom({ tolerance: 91 }), /tolerance/);
  assert.throws(() => exp.agentSettingsFrom({ upscale2x: true }), /Unknown setting: upscale2x/);
  assert.throws(() => exp.agentSettingsFrom([]), /JSON object/);
  assert.throws(() => exp.agentSettingsFrom("text"), /JSON object/);
});

test("registration prefers navigator.modelContext, then document, then legacy", () => {
  const navCalls = [];
  const docCalls = [];
  const navContext = {
    registerTool(tool, options) {
      navCalls.push(tool.name);
      assert.ok(options.signal instanceof AbortSignal);
      return Promise.resolve();
    },
    waitForToolsUntil(promise) { assert.ok(promise instanceof Promise); },
  };
  const docContext = {
    registerTool(tool) { docCalls.push(tool.name); return Promise.resolve(); },
  };
  const studio = createStudio({ navigatorModelContext: navContext, documentModelContext: docContext });
  assert.deepEqual(navCalls, [
    "vectorize_image", "revectorize", "get_state", "get_svg", "suggest_palettes", "clear_image",
  ]);
  assert.deepEqual(docCalls, []);
  assert.equal(studio.sandbox.rustorizer.registered(), true);

  const docOnlyCalls = [];
  const docOnly = createStudio({
    documentModelContext: { registerTool(tool) { docOnlyCalls.push(tool.name); return Promise.resolve(); } },
  });
  assert.equal(docOnlyCalls.length, 6);
  assert.equal(docOnly.sandbox.rustorizer.registered(), true);

  const legacyCalls = [];
  const legacy = createStudio({
    navigatorModelContext: {
      provideContext(context) { legacyCalls.push(context.tools.map((tool) => tool.name)); },
    },
    documentModelContext: {
      registerTool() { throw new Error("should not be called"); },
    },
  });
  assert.equal(legacyCalls.length, 1);
  assert.equal(legacyCalls[0].length, 6);
  assert.equal(legacy.sandbox.rustorizer.registered(), true);
});

test("failed registrations report false and fall back", async () => {
  const rejected = createStudio({
    navigatorModelContext: { registerTool: () => Promise.reject(new Error("no")) },
  });
  await rejected.ready;
  await Promise.resolve();
  assert.equal(rejected.sandbox.rustorizer.registered(), false);

  const legacyCalls = [];
  const fallback = createStudio({
    navigatorModelContext: { registerTool() { throw new Error("no"); } },
    documentModelContext: { provideContext(context) { legacyCalls.push(context.tools.length); } },
  });
  assert.deepEqual(legacyCalls, [6]);
  assert.equal(fallback.sandbox.rustorizer.registered(), true);
});

test("loadAgentImage rejects bad URLs, SVG, unsupported MIME, and oversized images", async () => {
  const studio = createStudio();
  const { exp } = studio;

  await assert.rejects(() => exp.loadAgentImage(""), /non-empty string/);
  await assert.rejects(() => exp.loadAgentImage("javascript:alert(1)"), /https?/);

  const response = (type, bytes = [1, 2, 3], headers = {}) => ({
    ok: true,
    status: 200,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    blob: async () => new Blob([new Uint8Array(bytes)], { type }),
  });

  studio.setFetchHandler(async () => response("image/svg+xml; charset=utf-8"));
  await assert.rejects(() => exp.loadAgentImage("https://example.test/logo.svg"), /SVG input is not supported/);

  studio.setFetchHandler(async () => response("application/octet-stream"));
  await assert.rejects(() => exp.loadAgentImage("https://example.test/logo.svg?x=1"), /SVG input is not supported/);

  studio.setFetchHandler(async () => response("image/avif"));
  await assert.rejects(() => exp.loadAgentImage("https://example.test/logo.avif"), /Unsupported image type image\/avif/);

  studio.setFetchHandler(async () => response("text/html"));
  await assert.rejects(() => exp.loadAgentImage("https://example.test/logo.png"), /Unsupported image type text\/html/);

  studio.setFetchHandler(async () => ({
    ...response("image/png"),
    headers: { get: (name) => (name.toLowerCase() === "content-length" ? String(15 * 1024 * 1024) : null) },
  }));
  await assert.rejects(() => exp.loadAgentImage("https://example.test/huge.png"), /limit is 14 MB/);

  studio.setFetchHandler(async () => ({
    ...response("image/png"),
    blob: async () => ({ size: 14 * 1024 * 1024 + 1, type: "image/png" }),
  }));
  await assert.rejects(() => exp.loadAgentImage("https://example.test/huge.png"), /limit is 14 MB/);

  studio.setFetchHandler(async () => ({
    ...response("image/png"),
    blob: async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); },
  }));
  await assert.rejects(() => exp.loadAgentImage("https://example.test/a.png"), /The run was cancelled/);

  studio.setFetchHandler(async (url, options) => {
    if (options?.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    if (url === "https://example.test/a.png") return response("image/png");
    throw new Error("unexpected " + url);
  });
  await assert.rejects(() => exp.loadAgentImage("https://example.test/a.png", AbortSignal.abort()), /The run was cancelled/);

  studio.setFetchHandler(async () => response("application/octet-stream"));
  const webp = await exp.loadAgentImage("https://example.test/pic.webp");
  assert.equal(webp.name, "pic.webp");
  assert.equal(webp.type, "image/webp");

  studio.setFetchHandler(async () => response("image/png"));
  const png = await exp.loadAgentImage("https://example.test/logo.png?x=1");
  assert.equal(png.name, "logo.png");
  assert.equal(png.type, "image/png");
});

test("clearStudio hides the spinner and stale runs cannot mutate state", async () => {
  const studio = createStudio();
  const { exp, getEl } = studio;
  await studio.ready;

  let resolveFetch;
  studio.setFetchHandler((url) => {
    if (url === "/v1/vectorize") return new Promise((resolve) => { resolveFetch = resolve; });
    throw new Error("unexpected " + url);
  });
  exp.state.apiOnline = true;
  await exp.setFile(fakeFile(), false);
  const pending = exp.vectorizeFile();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(getEl("svgLoading").classList.contains("hidden"), false);

  exp.clearStudio();
  assert.equal(getEl("svgLoading").classList.contains("hidden"), true);
  assert.equal(getEl("runBtn").textContent, "Run");
  assert.equal(exp.state.busy, false);
  assert.equal(exp.state.lastError, null);

  resolveFetch({ ok: true, status: 200, json: async () => vectorizeResult() });
  assert.equal(await pending, null);
  assert.equal(exp.state.lastError, null);
  assert.equal(exp.state.lastSvg, "");
  assert.equal(exp.state.lastResult, null);
});

test("clear_image cancels an in-flight image download", async () => {
  const studio = createStudio();
  const { sandbox, exp } = studio;
  await studio.ready;

  let resolveImage;
  studio.setFetchHandler((url) => {
    if (url === "https://example.test/logo.png") {
      return new Promise((resolve) => { resolveImage = resolve; });
    }
    throw new Error("unexpected " + url);
  });

  const pending = sandbox.rustorizer.vectorize("https://example.test/logo.png", { preset: "clipart" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(resolveImage);
  const cleared = await sandbox.rustorizer.clear();
  assert.equal(cleared.ok, true);

  resolveImage({
    ok: true,
    status: 200,
    headers: { get: () => null },
    blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
  });
  const out = await pending;
  assert.equal(out.ok, false);
  assert.match(out.error, /cancelled/);
  assert.equal(exp.state.file, null);
  assert.equal(exp.state.lastSvg, "");
});

test("loading a new image clears the previous result", async () => {
  const studio = createStudio();
  const { sandbox, exp } = studio;
  await studio.ready;

  studio.setFetchHandler(async (url) => {
    if (url === "/v1/vectorize") {
      return { ok: true, status: 200, json: async () => vectorizeResult() };
    }
    if (url === "https://example.test/a.png") {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
      };
    }
    throw new Error("unexpected " + url);
  });
  const out = await sandbox.rustorizer.vectorize("https://example.test/a.png");
  assert.equal(out.ok, true);
  assert.match(out.svg, /<svg/);
  assert.equal(exp.state.lastSvg.length > 0, true);

  await exp.setFile(fakeFile("next.png"), false);
  assert.equal(exp.state.lastSvg, "");
  assert.equal(exp.state.lastResult, null);
  const svg = await sandbox.rustorizer.getSvg();
  assert.equal(svg.ok, false);
  assert.match(svg.error, /No SVG yet/);
});

test("computePalettes falls back only when the native API is unavailable", async () => {
  const studio = createStudio();
  const { exp } = studio;
  await studio.ready;

  exp.state.file = fakeFile();
  exp.state.fileBytes = new Uint8Array([1, 2]);
  exp.state.apiOnline = true;
  studio.setFetchHandler(async () => { throw new Error("network down"); });
  const palettes = await exp.computePalettes([2, 4]);
  assert.deepEqual(palettes.map((palette) => palette.length), [2, 4]);
  assert.equal(exp.state.apiOnline, false);

  exp.state.apiOnline = true;
  studio.setFetchHandler(async () => ({
    ok: false,
    status: 400,
    json: async () => ({ error: "bad counts" }),
  }));
  await assert.rejects(() => exp.computePalettes([2]), /bad counts/);
  assert.equal(exp.state.apiOnline, true);

  studio.setFetchHandler(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ palettes: "not-a-list" }),
  }));
  const fallback = await exp.computePalettes([2]);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].length, 2);
  assert.equal(exp.state.apiOnline, false);
});

test("suggest_palettes rejects sparse and malformed counts", async () => {
  const studio = createStudio();
  const { sandbox } = studio;
  await studio.ready;

  const sparse = [4];
  sparse.length = 2;
  const out = await sandbox.rustorizer.suggestPalettes(sparse);
  assert.equal(out.ok, false);
  assert.equal(typeof out.error, "string");

  for (const counts of [[], [1], [65], [4.5], ["4"], new Array(9).fill(4)]) {
    const result = await sandbox.rustorizer.suggestPalettes(counts);
    assert.equal(result.ok, false, `expected rejection for ${JSON.stringify(counts)}`);
  }
});

test("responses report UTF-8 byte sizes, threshold behavior, and separate image/output sizes", async () => {
  const studio = createStudio({ imageWidth: 8, imageHeight: 6 });
  const { exp, sandbox } = studio;
  await studio.ready;
  exp.state.apiOnline = false;

  const svg = "<svg>é</svg>";
  const summary = exp.summarizeResult(vectorizeResult({
    document: { svg, width: 16, height: 12, layers: [{ paths: [{ segment_count: 2 }, { segment_count: 3 }] }] },
    colors: [{ fill: "#ffffff", area_pct: 25.04 }],
    timings: { total_ms: 1.234 },
  }));
  assert.equal(summary.svg_bytes, new TextEncoder().encode(svg).length);
  assert.equal(summary.segment_count, 5);
  assert.equal(summary.path_count, 2);
  assert.equal(summary.elapsed_ms, 1.2);
  assert.equal(summary.palette[0].area_pct, 25);
  assert.equal(summary.engine, "wasm");

  const tooLarge = "x".repeat(exp.AGENT_SVG_INLINE_LIMIT + 1);
  const inline = exp.agentVectorizeResponse(vectorizeResult({
    document: { svg: "x".repeat(exp.AGENT_SVG_INLINE_LIMIT), width: 8, height: 6, layers: [] },
    colors: [],
  }));
  assert.equal(typeof inline.svg, "string");
  const omitted = exp.agentVectorizeResponse(vectorizeResult({
    document: { svg: tooLarge, width: 8, height: 6, layers: [] },
    colors: [],
  }));
  assert.equal("svg" in omitted, false);
  assert.match(omitted.note, /left out/);
  assert.match(omitted.note, /get_svg/);

  exp.state.apiOnline = true;
  studio.setFetchHandler(async (url) => {
    if (url === "/v1/vectorize") {
      return {
        ok: true,
        status: 200,
        json: async () => vectorizeResult({
          document: { svg, width: 16, height: 12, layers: [] },
        }),
      };
    }
    if (url === "https://example.test/logo.png") {
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
      };
    }
    throw new Error("unexpected " + url);
  });
  const out = await sandbox.rustorizer.vectorize("https://example.test/logo.png", { upscale_2x: true });
  assert.equal(out.ok, true);
  assert.equal(out.image.width, 8);
  assert.equal(out.image.height, 6);
  assert.equal(out.result.width, 16);
  assert.equal(out.result.height, 12);
  assert.equal(out.result.engine, "native");
  assert.equal(out.settings.upscale_2x, true);
  assert.equal(out.result.svg_bytes, new TextEncoder().encode(svg).length);

  const unknown = await sandbox.rustorizer.revectorize({ upscale2x: true });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Unknown setting: upscale2x/);
});

test("property: agent queue never overlaps and survives failures", async () => {
  const studio = createStudio();
  const { exp } = studio;
  let seed = 0x1234567;
  const rand = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return seed / 0x100000000;
  };
  for (let run = 0; run < 20; run++) {
    let active = 0;
    let maxActive = 0;
    const starts = [];
    const tasks = Array.from({ length: 8 }, (_, index) => ({
      index,
      fail: rand() < 0.3,
      delay: Math.floor(rand() * 3),
    }));
    const results = await Promise.allSettled(tasks.map(({ index, fail, delay }) =>
      exp.queueAgentRun(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        starts.push(index);
        await new Promise((resolve) => setTimeout(resolve, delay));
        active -= 1;
        if (fail) throw new Error(`task-${index}`);
        return index;
      })
    ));
    assert.equal(maxActive, 1);
    assert.deepEqual(starts, tasks.map((task) => task.index));
    results.forEach((result, index) => {
      assert.equal(result.status, tasks[index].fail ? "rejected" : "fulfilled");
    });
  }
});

test("window.rustorizer exposes tool methods and resolves failures", async () => {
  const studio = createStudio();
  const { sandbox } = studio;
  await studio.ready;

  assert.deepEqual(clone(sandbox.rustorizer.tools()), [
    "vectorize_image", "revectorize", "get_state", "get_svg", "suggest_palettes", "clear_image",
  ]);
  const missing = await sandbox.rustorizer.getSvg();
  assert.deepEqual(clone(missing).ok, false);
  assert.match(missing.error, /No SVG yet/);

  const state = await sandbox.rustorizer.getState();
  assert.equal(state.ok, true);
  assert.equal(state.agent.webmcp, false);
  assert.deepEqual(clone(state.agent.tools), clone(sandbox.rustorizer.tools()));

  const cleared = await sandbox.rustorizer.clear();
  assert.equal(cleared.ok, true);
});
