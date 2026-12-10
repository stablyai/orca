import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import ts from 'typescript-api'
import { build } from 'esbuild'

// Pipe the baseline capture module on stdin. No Electron or visible terminal is launched.
const renderer = path.resolve('src/renderer/src')
const paneDirectory = path.join(renderer, 'components/terminal-pane')
const entry = [
  path.join(paneDirectory, 'snapshots/terminal-shutdown-layout-capture.ts'),
  path.join(paneDirectory, 'terminal-shutdown-layout-capture.ts')
].find(existsSync)
assert(entry, 'The checked-out revision must define terminal shutdown layout capture')
const activeLeafFile = [
  path.join(paneDirectory, 'layout/ownership/terminal-layout-active-leaf.ts'),
  path.join(paneDirectory, 'terminal-layout-leaf-ids.ts')
].find(existsSync)
assert(activeLeafFile, 'The checked-out revision must define active layout leaf resolution')
const mergeCapturedLeafStateFile = [
  path.join(paneDirectory, 'snapshots/merge-captured-leaf-state.ts'),
  path.join(paneDirectory, 'merge-captured-leaf-state.ts')
].find(existsSync)
assert(
  mergeCapturedLeafStateFile,
  'The checked-out revision must define captured leaf state merging'
)
const sources = [readFileSync(0, 'utf8'), readFileSync(entry, 'utf8')]
assert(sources.every((source) => source.includes('export function captureTerminalShutdownLayout')))
const layoutFile = [
  'components/terminal-pane/layout/terminal-layout-dom-serialization.ts',
  'components/terminal-pane/layout-serialization.ts'
]
  .map((file) => path.join(renderer, file))
  .find(existsSync)
assert(layoutFile, 'The checked-out revision must define terminal layout serialization')
const layoutSource = readFileSync(layoutFile, 'utf8')
const layoutAst = ts.createSourceFile(layoutFile, layoutSource, ts.ScriptTarget.Latest, true)
const layoutNames = ['getLayoutChildNodes', 'serializePaneTree', 'serializeTerminalLayout']
const layoutFunctions = layoutAst.statements.filter(
  (node) => ts.isFunctionDeclaration(node) && layoutNames.includes(node.name?.text)
)
assert.equal(layoutFunctions.length, layoutNames.length)
const layoutSubset = `import { isTerminalLeafId } from ${JSON.stringify(path.resolve('src/shared/workspace-layout/stable-pane-id.ts'))};
import { readSplitRatio, readFlexSplitRatio } from '@/lib/pane-manager/pane-layout/pane-split-ratio';
import { SPLIT_RATIO_TOLERANCE } from ${JSON.stringify(path.resolve('src/shared/workspace-layout/terminal-topology/terminal-pane-tree.ts'))};
${layoutFunctions.map((node) => node.getText(layoutAst)).join('\n')}`

async function load(source) {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    alias: { '@': renderer },
    plugins: [
      {
        name: 'capture-benchmark',
        setup(builder) {
          builder.onLoad({ filter: /terminal-shutdown-layout-capture\.ts$/ }, () => ({
            contents: `${source}\nexport { fitsSessionScrollbackByteLimit, MAX_BUFFER_BYTES };`,
            loader: 'ts',
            resolveDir: path.dirname(entry)
          }))
          // Historical inputs keep their bodies while imports select this checkout's defining owners.
          builder.onResolve({ filter: /(?:^|[/\\])terminal-pane-layout-tree$/ }, () => ({
            path: path.resolve(
              'src/shared/workspace-layout/terminal-topology/terminal-pane-layout-tree.ts'
            )
          }))
          builder.onResolve({ filter: /^(?:\.\.\/)+shared\// }, (args) => {
            const target = path.resolve('src/shared', args.path.split('/shared/')[1])
            return { path: existsSync(target) ? target : `${target}.ts` }
          })
          builder.onResolve({ filter: /(?:^|[/\\])merge-captured-leaf-state$/ }, () => ({
            path: mergeCapturedLeafStateFile
          }))
          builder.onResolve(
            { filter: /(?:^|[/\\])(?:terminal-layout-leaf-ids|terminal-layout-active-leaf)$/ },
            () => ({ path: activeLeafFile })
          )
          builder.onResolve(
            { filter: /(?:^|[/\\])(?:layout-serialization|terminal-layout-dom-serialization)$/ },
            () => ({ path: layoutFile })
          )
          builder.onLoad(
            { filter: /[/\\](?:layout-serialization|terminal-layout-dom-serialization)\.ts$/ },
            () => ({
              contents: layoutSubset,
              loader: 'ts',
              resolveDir: path.dirname(layoutFile)
            })
          )
          builder.onResolve({ filter: /pane-terminal-output-scheduler$/ }, () => ({
            path: 'capture-scheduler',
            namespace: 'fixture'
          }))
          builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
            contents: 'export function flushTerminalOutput(terminal) { terminal.recordFlush?.(); }',
            loader: 'js'
          }))
        }
      }
    ]
  })
  const bundled = `${result.outputFiles[0].text}\n//# sourceURL=shutdown-byte-limit-benchmark-bundle.js`
  return import(`data:text/javascript;base64,${Buffer.from(bundled).toString('base64')}`)
}
const modules = await Promise.all(sources.map(load))
const captures = modules.map((module) => module.captureTerminalShutdownLayout)
const predicates = modules.map((module) => module.fitsSessionScrollbackByteLimit)

class FixtureElement {
  constructor({ classes = [], dataset = {}, children = [], firstElementChild = null } = {}) {
    this.classList = { contains: (name) => classes.includes(name) }
    this.dataset = dataset
    this.children = children
    this.firstElementChild = firstElementChild
    this.style = { flex: '1' }
  }
}
globalThis.HTMLElement = FixtureElement

function leafId(index) {
  return `${String(index + 1).padStart(8, '0')}-1111-4111-8111-111111111111`
}

function captureArgs(panes, captureBuffers = true, cleared = false) {
  const leaves = panes.map(
    (pane) =>
      new FixtureElement({
        classes: ['pane'],
        dataset: { leafId: pane.leafId }
      })
  )
  let root = leaves[0] ?? null
  let storedRoot = panes[0] ? { type: 'leaf', leafId: panes[0].leafId } : null
  for (const leaf of leaves.slice(1)) {
    root = new FixtureElement({ classes: ['pane-split', 'is-horizontal'], children: [root, leaf] })
    storedRoot = {
      type: 'split',
      direction: 'horizontal',
      first: storedRoot,
      second: { type: 'leaf', leafId: leaf.dataset.leafId }
    }
  }
  assert.equal(storedRoot === null, panes.length === 0)
  if (storedRoot) {
    assert.equal(storedRoot.type, panes.length === 1 ? 'leaf' : 'split')
  }
  const prior = Object.fromEntries(panes.map((pane) => [pane.leafId, 'prior-buffer']))
  return {
    manager: { getPanes: () => panes, getActivePane: () => panes[0] ?? null },
    container: new FixtureElement({ firstElementChild: root }),
    expandedPaneId: panes[1]?.id ?? null,
    paneTransports: new Map(
      panes.map((pane, index) => [
        pane.id,
        {
          getPtyId: () => (index % 2 ? null : `ssh:target@@pty-${index}`)
        }
      ])
    ),
    paneTitlesByPaneId: Object.fromEntries(panes.map((pane) => [pane.id, `title-${pane.id}`])),
    existingLayout: Object.freeze({
      root: storedRoot,
      activeLeafId: panes[0]?.leafId ?? null,
      expandedLeafId: panes[1]?.leafId ?? null,
      buffersByLeafId: Object.freeze(prior),
      scrollbackRefsByLeafId: Object.freeze({ [leafId(0)]: 'v1-prior' }),
      ptyIdsByLeafId: Object.freeze({ [leafId(1)]: 'local-prior' })
    }),
    captureBuffers,
    clearedScrollbackLeafIds: new Set(cleared ? [leafId(0)] : [])
  }
}

function syntheticFixture(config) {
  const events = []
  const panes = config.units.map((unit, index) =>
    Object.freeze({
      id: index + 1,
      leafId: leafId(index),
      terminal: Object.freeze({
        options: { scrollback: config.rows },
        cols: 120,
        rows: 40,
        buffer: {
          active: { cursorX: index, cursorY: index },
          normal: { length: config.rows + 40 }
        },
        recordFlush: () => events.push(['flush', index])
      }),
      serializeAddon: {
        serialize(options) {
          const rows = options?.scrollback ?? 0
          events.push(['serialize', index, rows])
          if (config.fail && index === 0) {
            throw new Error('fixture serializer failure')
          }
          return unit.repeat(Math.max(0, rows))
        }
      }
    })
  )
  return { args: captureArgs(panes, config.capture, config.cleared), events }
}

let seed = 0x17c0ffee
function random(max) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return (seed >>> 8) % max
}
const limit = modules[0].MAX_BUFFER_BYTES
assert.equal(modules[1].MAX_BUFFER_BYTES, limit)
const units = ['x', 'é', '界', '😀', '\ud83d', '\udc00', '\x1b[31mtext\x1b[0m\r\n', '']
let comparisons = 0
// Serialize passes and scrollback rows requested per arm; the arms may pick different tails.
const work = [0, 0].map(() => ({ passes: 0, rows: 0 }))
function paneEvents(events, kind, index) {
  return events.filter((event) => event[0] === kind && event[1] === index)
}
function withoutBuffers(layout) {
  const { buffersByLeafId: _buffers, ...rest } = layout
  return rest
}
/** Arms must agree unless the baseline trimmed; a trimmed tail is whole rows within the cap. */
function assertEquivalentBuffers(candidate, baseline, isWholeRowTail) {
  assert.deepEqual(withoutBuffers(candidate.layout), withoutBuffers(baseline.layout))
  const buffers = [baseline, candidate].map((result) => result.layout.buffersByLeafId ?? {})
  assert.deepEqual(Object.keys(buffers[1]), Object.keys(buffers[0]))
  for (const [id, expected] of Object.entries(buffers[0])) {
    const actual = buffers[1][id]
    if (baseline.trimmedLeafIds.has(id)) {
      assert(actual.length > 0 && isWholeRowTail(id, actual))
      assert.equal(predicates[1](actual), predicates[0](expected))
    } else {
      assert.equal(actual, expected)
    }
  }
}
function compareFixture(config) {
  const results = captures.map((capture, arm) => {
    const fixture = syntheticFixture(config)
    const layout = capture(fixture.args)
    const trimmedLeafIds = new Set()
    for (const index of config.units.keys()) {
      const passes = paneEvents(fixture.events, 'serialize', index)
      // The flush must precede every buffer read.
      assert.notEqual(fixture.events.find((event) => event[1] === index)?.[0], 'serialize')
      work[arm].passes += passes.length
      work[arm].rows += passes.reduce((total, event) => total + event[2], 0)
      if (passes.length > 1) {
        trimmedLeafIds.add(leafId(index))
      }
    }
    const flushes = fixture.events.filter((event) => event[0] === 'flush')
    return { layout, trimmedLeafIds, flushes }
  })
  assert.deepEqual(results[1].flushes, results[0].flushes)
  assertEquivalentBuffers(results[1], results[0], (id, buffer) => {
    const index = Number(id.slice(0, 8)) - 1
    const unit = config.units[index]
    const cursorRestore = `\x1b[${index + 1};${index + 1}H`
    const rows = buffer.endsWith(cursorRestore) ? buffer.slice(0, -cursorRestore.length) : buffer
    return rows === unit.repeat(rows.length / unit.length)
  })
  if (config.capture && !config.fail && config.rows > 0) {
    for (const [index, unit] of config.units.entries()) {
      if (unit) {
        assert(results[1].layout.buffersByLeafId?.[leafId(index)])
      }
    }
  }
  comparisons++
}
for (const unit of units.filter(Boolean)) {
  for (let delta = -2; delta <= 2; delta++) {
    const rows = Math.floor((limit - 7) / Buffer.byteLength(unit)) + delta
    compareFixture({ units: [unit], rows, capture: true, cleared: false, fail: false })
  }
}
for (let iteration = 0; iteration < 1500; iteration++) {
  compareFixture({
    units: Array.from({ length: random(4) }, () => units[random(units.length)].repeat(random(50))),
    rows: random(2000),
    capture: random(5) !== 0,
    cleared: random(3) === 0,
    fail: random(9) === 0
  })
}
for (const unit of units) {
  for (const length of [0, 1, 64, limit - 1, limit, limit + 1]) {
    const input = unit.repeat(length)
    assert.equal(predicates[1](input), predicates[0](input))
  }
}
console.log(`${comparisons} full capture layouts and 48 byte-fit cases are equivalent`)
console.log(JSON.stringify({ syntheticWork: { baseline: work[0], candidate: work[1] } }))

function sample(arm, input, repeats) {
  const start = performance.now()
  let output
  for (let i = 0; i < repeats; i++) {
    output = arm(input)
  }
  return { elapsed: (performance.now() - start) / repeats, output }
}

function benchmark(name, input, arms, minimumRepeats = 1, assertEquivalent = assert.deepEqual) {
  const expected = arms.map((arm) => arm(input))
  assertEquivalent(expected[1], expected[0])
  for (const arm of arms) {
    const until = performance.now() + 250
    while (performance.now() < until) {
      sample(arm, input, 1)
    }
  }
  const repeats = Math.max(
    minimumRepeats,
    Math.min(100000, Math.ceil(50 / sample(arms[0], input, 1).elapsed))
  )
  /** @type {number[][]} */
  const times = [[], []]
  for (let pair = 0; pair < 8; pair++) {
    for (const index of pair % 2 ? [1, 0] : [0, 1]) {
      const result = sample(arms[index], input, repeats)
      times[index].push(result.elapsed)
      assert.deepEqual(result.output, expected[index])
    }
  }
  const median = times.map((values) => {
    values.sort((a, b) => a - b)
    return (values[3] + values[4]) / 2
  })
  console.log(JSON.stringify({ name, repeats, median, times }))
}

console.log(
  JSON.stringify({
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    pairs: 8,
    unit: 'ms'
  })
)
for (const size of [64, 32768, limit, 2 * 1024 * 1024]) {
  benchmark(`fit ASCII ${size} code units`, 'x'.repeat(size), predicates)
  benchmark(`fit Unicode ${size} code units`, '界'.repeat(size), predicates)
}

const xterm = await import('@xterm/headless')
const addon = await import('@xterm/addon-serialize')
const Terminal = xterm.Terminal ?? xterm.default.Terminal
const SerializeAddon = addon.SerializeAddon ?? addon.default.SerializeAddon
for (const [rows, unicode, paneCount, scrollback] of [
  [50, false, 1, 5000],
  [500, false, 1, 5000],
  [5000, false, 1, 5000],
  [5000, true, 1, 5000],
  [500, false, 8, 5000],
  [8000, false, 1, 50000],
  [50000, false, 1, 50000]
]) {
  const panes = []
  for (let index = 0; index < paneCount; index++) {
    const terminal = new Terminal({ cols: 120, rows: 40, scrollback, allowProposedApi: true })
    const serializeAddon = new SerializeAddon()
    terminal.loadAddon(serializeAddon)
    const row = unicode ? '界é😀'.repeat(15) : 'line x'.repeat(18)
    await new Promise((resolve) => terminal.write(`${row}\r\n`.repeat(rows), resolve))
    panes.push({ id: index + 1, leafId: leafId(index), terminal, serializeAddon })
  }
  try {
    const trimmedLeafIds = new Set(
      panes
        .filter((pane) => !predicates[0](pane.serializeAddon.serialize({ scrollback })))
        .map((pane) => pane.leafId)
    )
    benchmark(
      `full capture ${paneCount} panes / ${rows} ${unicode ? 'Unicode' : 'ASCII'} lines / ${scrollback} scrollback`,
      captureArgs(panes),
      captures,
      4,
      (candidate, baseline) =>
        assertEquivalentBuffers(
          { layout: candidate },
          { layout: baseline, trimmedLeafIds },
          // Both arms must be whole-row suffixes of each other (including cursor restore).
          (id, buffer) => {
            const expected = baseline.buffersByLeafId[id]
            const [longer, shorter] =
              expected.length >= buffer.length ? [expected, buffer] : [buffer, expected]
            return (
              longer.endsWith(shorter) &&
              (longer.length === shorter.length ||
                longer.slice(0, longer.length - shorter.length).endsWith('\r\n'))
            )
          }
        )
    )
  } finally {
    panes.forEach((pane) => pane.terminal.dispose())
  }
}
