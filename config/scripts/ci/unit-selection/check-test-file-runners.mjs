#!/usr/bin/env node
// Static gate: a checked-in test file that no runner collects passes vacuously, so every one must be collected.

import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readlinkSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import ts from 'typescript-api'
import { defaultExclude } from 'vitest/config'
import {
  isPluginTestDirectory,
  PLUGIN_TEST_FILE
} from '../../../../src/cli/plugins/authoring/plugin-test-files.ts'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { UNIT_EXCLUDE, UNIT_INCLUDE } from './dependency-graph/ci-unit-files.mjs'

const VITEST_DEFAULT_INCLUDE = '**/*.{test,spec}.?(c|m)[jt]s?(x)'

const TEST_FILE_NAME = /\.(?:test|spec|e2e|bench)\.[cm]?[jt]sx?$/

// Mirror literals must appear in runner sources; list manual rows each run so their lack of CI remains visible.
const NON_UNIT_TEST_RUNNERS = [
  {
    name: 'Orca example plugin tests (orca plugin test <dir>)',
    manual: true,
    selects(file, symlinks) {
      if (!file.startsWith('examples/plugins/') || symlinks.has(file)) {
        return false
      }
      const parts = file.split('/')
      return (
        parts.length > 3 &&
        parts.slice(3, -1).every(isPluginTestDirectory) &&
        PLUGIN_TEST_FILE.test(parts.at(-1))
      )
    },
    sources: ['src/cli/plugins/authoring/plugin-test-runner.ts'],
    mirrors: [
      'PLUGIN_TEST_FILE.test(entry.name)',
      'entry.isFile()',
      'isPluginTestDirectory(entry.name)'
    ]
  },
  {
    name: 'Playwright e2e',
    include: ['tests/e2e/**/*.spec.ts'],
    sources: ['tests/playwright.config.ts'],
    mirrors: ["testDir: './e2e'", "testMatch: '**/*.spec.ts'"]
  },
  {
    name: 'layout owner switch-on Playwright',
    include: ['tests/layout-owner-e2e/**/*.spec.ts'],
    sources: ['tests/layout-owner-playwright.config.ts'],
    mirrors: ["testDir: './layout-owner-e2e'", "testMatch: '**/*.spec.ts'"]
  },
  {
    name: 'component fixtures Playwright',
    include: ['tests/component-fixtures/**/*.spec.ts'],
    sources: ['tests/component-fixtures/playwright.config.ts'],
    mirrors: ["testDir: '.'", "testMatch: '*.spec.ts'"]
  },
  {
    name: 'computer-use e2e',
    include: ['tests/e2e/desktop/computer-use/computer-*.e2e.ts'],
    sources: ['tests/e2e/vitest.config.ts'],
    mirrors: ["'tests/e2e/desktop/computer-use/computer-*.e2e.ts'"]
  },
  {
    name: 'bot automation eval (pnpm eval:bot-automations)',
    manual: true,
    include: ['src/cli/bot-automation-eval/*.eval.ts'],
    sources: ['config/vitest.bot-automation-eval.config.ts'],
    mirrors: ["'src/cli/bot-automation-eval/*.eval.ts'"]
  },
  {
    name: 'bot orchestration eval (pnpm eval:bot-orchestration)',
    manual: true,
    include: ['src/cli/bot-orchestration-eval/*.eval.ts'],
    sources: ['config/vitest.bot-orchestration-eval.config.ts'],
    mirrors: ["'src/cli/bot-orchestration-eval/*.eval.ts'"]
  },
  {
    name: 'bots chat-tree bench (node tests/tools/benchmarks/bot-chat-tree/bot-chat-tree-bench.mjs)',
    manual: true,
    include: ['tests/tools/benchmarks/bot-chat-tree/*-benchmark.ts'],
    sources: ['tests/tools/benchmarks/bot-chat-tree/vitest.bot-chat-tree-bench.config.ts'],
    mirrors: ["'tests/tools/benchmarks/bot-chat-tree/bot-chat-tree-notices-benchmark.ts'"]
  },
  {
    name: 'mobile',
    include: ['mobile/src/**/*.test.ts', 'mobile/src/**/*.test.tsx', 'mobile/scripts/**/*.test.ts'],
    sources: ['mobile/vitest.config.ts'],
    mirrors: [
      'root: import.meta.dirname',
      "'src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.ts'"
    ]
  },
  ...['push', 'relay'].map((app) => ({
    name: `cloud ${app}`,
    include: [`cloud/apps/${app}/src/**/*.test.ts`],
    sources: [`cloud/apps/${app}/vitest.config.ts`],
    mirrors: ["include: ['src/**/*.test.ts']"]
  })),
  ...['relay-edge', 'connector-wake'].map((app) => ({
    name: `cloud ${app}`,
    include: [`cloud/apps/${app}/test/**/*.test.ts`],
    sources: [`cloud/apps/${app}/vitest.config.ts`],
    mirrors: ["include: ['test/**/*.test.ts']"]
  })),
  ...[
    'cloud/apps/relay-ingress',
    'cloud/packages/cloud-database',
    'cloud/packages/connector-contract',
    'cloud/packages/postgres-schema',
    'cloud/packages/push-contract',
    'cloud/packages/relay-contract'
  ].map((dir) => ({
    name: dir,
    include: [`${dir}/${VITEST_DEFAULT_INCLUDE}`],
    sources: [`${dir}/package.json`],
    mirrors: ['vitest run']
  }))
]

const DEDICATED_UNIT_FILES = UNIT_EXCLUDE.filter((glob) => !defaultExclude.includes(glob))

export const TEST_RUNNERS = [
  { name: 'unit (config/vitest.config.ts)', include: UNIT_INCLUDE, exclude: UNIT_EXCLUDE },
  {
    // Why mirrors: an UNIT_EXCLUDE entry no workflow names would otherwise leave CI silently.
    name: 'dedicated unit jobs (UNIT_EXCLUDE)',
    include: DEDICATED_UNIT_FILES,
    // Those jobs run config/vitest.config.ts, so a file there still needs a UNIT_INCLUDE name.
    within: UNIT_INCLUDE,
    sources: ['.github/workflows/pr.yml', '.github/workflows/unit-tests.yml'],
    mirrors: DEDICATED_UNIT_FILES.map((glob) => glob.replace(/\*\*$/, ''))
  },
  ...NON_UNIT_TEST_RUNNERS
]

const CODE_FILE = /\.[cm]?[jt]sx?$/
const TEST_FRAMEWORK_IMPORT = /\bfrom\s+['"](?:vitest|node:test|@playwright\/test|bun:test)['"]/
const TEST_REGISTRATION =
  /^\s*(?:describe|it|test|suite|bench)(?:\.\w+)*(?:\([^)]*\))?\s*\(\s*[`'"]/m

export function isTestLike(file, source) {
  return (
    TEST_FILE_NAME.test(file) ||
    (TEST_FRAMEWORK_IMPORT.test(source) && TEST_REGISTRATION.test(source))
  )
}

export function findRunnerDrift(runners, readSource) {
  const problems = []
  for (const { name, sources = [], mirrors = [] } of runners) {
    const texts = sources.map((source) => [source, readSource(source)])
    for (const [source, text] of texts) {
      if (text === null) {
        problems.push(`${name}: ${source} is missing`)
      }
    }
    const combined = texts.map(([, text]) => text ?? '').join('\n')
    for (const literal of mirrors) {
      if (!combined.includes(literal)) {
        problems.push(`${name}: ${sources.join(', ')} do not contain ${JSON.stringify(literal)}`)
      }
    }
  }
  return problems
}

function collects({ include, within = include, exclude = [], selects }, file, symlinks) {
  if (selects) {
    return selects(file, symlinks)
  }
  const matches = (glob) => path.matchesGlob(file, glob)
  return include.some(matches) && within.some(matches) && !exclude.some(matches)
}

// Vite's default resolve.extensions, in its order.
const RESOLVE_EXTENSIONS = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json']
const TS_SOURCE_TWINS = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts']
}

// Why not ci-unit-dependency-graph: it keeps every plausible candidate, which cannot prove a run.
export function resolveRuntimeImport(importer, specifier, files) {
  const base = sourceImportPath(importer, specifier)
  if (base === null) {
    return null
  }
  const extension = path.posix.extname(base)
  const stem = base.slice(0, base.length - extension.length)
  const candidates = [
    base,
    ...(TS_SOURCE_TWINS[extension] ?? []).map((twin) => stem + twin),
    ...RESOLVE_EXTENSIONS.map((suffix) => base + suffix),
    ...RESOLVE_EXTENSIONS.map((suffix) => `${base}/index${suffix}`)
  ]
  return candidates.find((candidate) => files.has(candidate)) ?? null
}

const TYPESCRIPT_FILE = /\.[cm]?tsx?$/
const TRANSPILE_OPTIONS = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ESNext,
  jsx: ts.JsxEmit.Preserve
}

function importsOf(file, source, files) {
  return ts
    .preProcessFile(source, true, true)
    .importedFiles.map(({ fileName }) => resolveRuntimeImport(file, fileName, files))
    .filter((resolved) => resolved !== null)
}

// Transpile to match Vitest erasure of type-only/unused/typeof-import edges; verbatimModuleSyntax would add conservative false failures.
function runtimeImportsOf(file, source, files) {
  if (!TYPESCRIPT_FILE.test(file)) {
    return importsOf(file, source, files)
  }
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: TRANSPILE_OPTIONS,
    reportDiagnostics: false
  })
  return importsOf(file, outputText, files)
}

// A suite module (e.g. `Foo.case.spec.tsx`) is collected when a selected entry file imports it.
export function findUncollectedTestFiles(sources, runners, symlinks = new Map()) {
  const files = new Set(sources.keys())
  const selected = new Set(
    [...files].filter((file) => runners.some((runner) => collects(runner, file, symlinks)))
  )
  const candidates = [...files].filter(
    (file) => !selected.has(file) && isTestLike(file, sources.get(file))
  )
  // Only source edges reaching candidate tests need slower transpilation; other edges cannot collect them.
  // Imported symlinks lead to the tracked target and its own relative imports.
  function dependencies(file, analyze) {
    if (!symlinks.has(file)) {
      return analyze(file, sources.get(file), files)
    }
    const target = symlinks.get(file)
    return files.has(target) ? [target] : []
  }
  const importers = new Map()
  for (const file of files) {
    for (const imported of dependencies(file, importsOf)) {
      importers.set(imported, (importers.get(imported) ?? new Set()).add(file))
    }
  }
  const reachesCandidate = new Set(candidates)
  for (const file of reachesCandidate) {
    for (const importer of importers.get(file) ?? []) {
      reachesCandidate.add(importer)
    }
  }
  const collected = new Set([...selected].filter((file) => reachesCandidate.has(file)))
  for (const file of collected) {
    for (const imported of dependencies(file, runtimeImportsOf)) {
      if (reachesCandidate.has(imported)) {
        collected.add(imported)
      }
    }
  }
  return candidates.filter((file) => !collected.has(file))
}

function trackedCodeSources(root) {
  // Why git: worktrees and build output nest under the checkout, and only committed files matter.
  const stdout = execFileSync('git', ['ls-files', '--stage', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  })
  const sources = new Map()
  const symlinks = new Map()
  for (const record of stdout.split('\0')) {
    const file = record.slice(record.indexOf('\t') + 1)
    if (!CODE_FILE.test(file) || file.split('/').includes('node_modules')) {
      continue
    }
    // The Git mode survives checkouts that materialize symlinks as plain text.
    if (record.startsWith('120000 ')) {
      const alias = path.join(root, file)
      const link = lstatSync(alias).isSymbolicLink()
        ? readlinkSync(alias)
        : readFileSync(alias, 'utf8')
      const target = path.resolve(path.dirname(alias), link)
      symlinks.set(file, path.relative(root, target).split(path.sep).join('/'))
      sources.set(file, '')
    } else {
      sources.set(file, readFileSync(path.join(root, file), 'utf8'))
    }
  }
  return { sources, symlinks }
}

function main(root) {
  const drift = findRunnerDrift(TEST_RUNNERS, (file) => {
    try {
      return readFileSync(path.join(root, file), 'utf8')
    } catch {
      return null
    }
  })
  const { sources, symlinks } = trackedCodeSources(root)
  const uncollected = findUncollectedTestFiles(sources, TEST_RUNNERS, symlinks)
  for (const problem of drift) {
    console.error(`Runner list is out of date: ${problem}`)
  }
  for (const file of uncollected) {
    console.error(`No test runner collects ${file}`)
  }
  if (drift.length > 0 || uncollected.length > 0) {
    console.error(
      'Rename the file to a collected pattern, import it from a collected entry, or add its runner to TEST_RUNNERS in config/scripts/ci/unit-selection/check-test-file-runners.mjs.'
    )
    return 1
  }
  for (const runner of TEST_RUNNERS.filter(({ manual }) => manual)) {
    const files = [...sources.keys()].filter((file) => collects(runner, file, symlinks))
    console.log(`Manual only, no CI job: ${runner.name}: ${files.join(', ')}`)
  }
  console.log('Every checked-in test file is collected by a test runner.')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd()))
}
