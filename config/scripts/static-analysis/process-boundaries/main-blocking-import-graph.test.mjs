import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { describeSourceText } from './event-loop-source-text.mjs'
import { createGatedCallCollector } from './gated-call-use-collector.mjs'

// A dropped edge silently exempts main-loaded code as worker-only, so both scanners must give this exact graph.
const FILES = {
  'package.json': '{"dependencies":{"zod":"1"},"imports":{"#shared/*":"./src/shared/*.ts"}}',
  'tsconfig.json': '{"files":[],"compilerOptions":{"paths":{"@/*":["./src/view/*"]}}}',
  'src/target.ts': 'export const a = 1, b = 2\nexport default a',
  'src/both.ts': 'export const a = 1',
  'src/both.tsx': 'export const a = 1',
  'src/folder/index.ts': 'export const a = 1',
  'src/module.mts': 'export const a = 1',
  'src/data.json': '{"a":1}',
  'src/shared/deep/value.ts': 'export const a = 1',
  'src/view/panel.ts': 'export const a = 1',
  'src/static.ts': `import { a } from './target'\nimport './both'\nexport * from './folder'\nimport { b } from './target'\na(b)`,
  'src/unused.ts': `import { a } from './target'\nimport type { b } from './both'\nexport type T = typeof a`,
  'src/unused-js.js': `import { a } from './target'`,
  'src/inline-types.ts': `import { type a } from './both'\nexport { /* } */ type b } from './target'\nimport {} from './folder'`,
  'src/aliases.ts': `import { a } from '#shared/deep/value'\nimport { a as p } from '@/panel'\nimport z from 'zod'\na(p, z)`,
  'src/extensions.ts': `import { a } from './target.js'\nimport { a as m } from './module.mjs'\nimport data from './data.json'\na(m, data)`,
  'src/externals.ts': `import icon from './icon.png?asset'\nimport addon from './addon.node'\nimport fs from 'node:fs'\nfs(icon, addon)`,
  'src/runtime.ts': `export const load = () => import('./target')\nif (false) {\n  import('./both')\n}\nif (process.env.NODE_ENV === 'test') {\n  import('./folder')\n}`,
  'src/requires.ts': `import kept = require('./both')\nimport { b } from './folder'\nexport const load = () => (require as Function)('./target')`,
  'src/outside-list.ts': `import '../lib/chained'`,
  'lib/chained.ts': `import '../src/target'`,
  'src/main/index.ts': `import { createRequire } from 'node:module'
    const load = createRequire(import.meta.url)
    load('./shared-work')`,
  'src/main/imessage/imessage-worker-entry.ts': `import '../shared-work'; import '../private-work'`,
  'src/main/shared-work.ts': 'export const work = true',
  'src/main/private-work.ts': 'export const work = false'
}
const EXPECTED = {
  'src/static.ts': ['src/target.ts', 'src/both.tsx', 'src/folder/index.ts', 'src/target.ts'],
  'src/unused.ts': [],
  'src/unused-js.js': ['src/target.ts'],
  'src/inline-types.ts': ['src/target.ts'],
  'src/aliases.ts': ['src/shared/deep/value.ts', 'src/view/panel.ts'],
  'src/extensions.ts': ['src/target.ts', 'src/module.mts', 'src/data.json'],
  'src/externals.ts': [],
  'src/runtime.ts': ['src/target.ts', 'src/folder/index.ts'],
  'src/requires.ts': ['src/both.tsx', 'src/target.ts'],
  'src/outside-list.ts': ['lib/chained.ts'],
  'lib/chained.ts': ['src/target.ts']
}
const SCANNED = Object.keys(EXPECTED).filter((file) => file.startsWith('src/'))

let root
beforeAll(() => {
  root = mkdtempSync(path.join(tmpdir(), 'main-blocking-graph-'))
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true })
  for (const [file, contents] of Object.entries(FILES)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), contents)
  }
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

const require = createRequire(import.meta.url)
const bunManifest = require.resolve('bun/package.json')
// Node has no Bun.Transpiler, so there every edge comes from esbuild.
const RUNTIMES = [
  [
    'Node',
    process.env.ORCA_TEST_NODE_EXECUTABLE ?? process.execPath,
    ['--input-type=module', '-e']
  ],
  ['Bun', path.join(path.dirname(bunManifest), require(bunManifest).bin.bun), ['-e']]
]

function graphUnder(program, evalArgs, files) {
  const script = `
    const { collectImportGraph } = await import(${JSON.stringify(new URL('repo-import-graph.mjs', import.meta.url).href)})
    const graph = await collectImportGraph(process.cwd(), ${JSON.stringify(files)})
    const { readEventLoopSources } = await import(${JSON.stringify(new URL('main-blocking-import-graph.mjs', import.meta.url).href)})
    const sources = await readEventLoopSources(process.cwd(), ['src/main'])
    console.log(JSON.stringify({ graph: [...graph], guarded: [...sources.keys()] }))`
  const output = execFileSync(program, [...evalArgs, script], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return JSON.parse(output)
}

const edgesOf = (graph) =>
  Object.fromEntries(Object.keys(EXPECTED).map((file) => [file, graph.get(file)]))

it.each(RUNTIMES)('gives the same edges under %s', (_name, program, evalArgs) => {
  const { graph, guarded } = graphUnder(program, evalArgs, SCANNED)
  expect(edgesOf(new Map(graph))).toEqual(EXPECTED)
  expect(guarded).toEqual(['src/main/index.ts', 'src/main/shared-work.ts'])
})

it.each(RUNTIMES)(
  'fails under %s on an import that does not resolve',
  (_name, program, evalArgs) => {
    writeFileSync(path.join(root, 'src/broken.ts'), `import './missing'`)
    expect(() => graphUnder(program, evalArgs, ['src/broken.ts'])).toThrow('./missing')
  }
)

const collector = createGatedCallCollector(
  [
    { modules: ['fs', 'node:fs'], exportPattern: /Sync$/, advice: { statSync: 'x' } },
    { modules: ['src/main/helper'], advice: { load: 'x', default: 'x' } },
    { modules: [], globals: ['Atomics'], advice: { wait: 'x' } }
  ],
  'test'
)

// couldMatch skips the parse, so a false answer for any of these would hide a blocking call.
it.each([
  [1, `import { statSync } from 'node:fs'\nstatSync('a')`],
  [1, `import f from "\\u0066s"\nf['st\\x61tSync']('a')`],
  [1, `const f = require('f\\\ns')\nf.stat\\u0053ync('a')`],
  [1, `process.getBuiltinModule(\`fs\`).rmSync('a')`],
  [1, `import anything from '../main/helper.js'\nanything()`],
  [1, `const { load: run } = await import('.\\/\\helper')\nrun()`],
  [2, `export /* all */ * from './helper'`],
  [1, `Atomics['wait'](x, 0, 0)`]
])('counts and never skips %i use(s) in %s', (count, contents) => {
  const file = 'src/main/caller.ts'
  expect(collector.collectUses(file, contents).count).toBe(count)
  expect(collector.couldMatch(file, contents, describeSourceText(file, contents))).toBe(true)
})
