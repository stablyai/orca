#!/usr/bin/env node
// Static gate: a checked-in test file that no runner collects passes vacuously, so every one must be collected.

import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { defaultExclude } from 'vitest/config'
import { analysisSignature } from '../../static-analysis/clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../../static-analysis/clone-result-cache/clone-result-cache.mjs'
import { nodeServerTestPaths } from '../../node-server/qualification/node-server-test-paths.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { WINDOWS_BOUNDARY_TESTS } from '../../workflow/source-routing/pr-package-test-paths.mjs'
import { UNIT_EXCLUDE, UNIT_INCLUDE } from './dependency-graph/ci-unit-files.mjs'

const VITEST_DEFAULT_INCLUDE = '**/*.{test,spec}.?(c|m)[jt]s?(x)'

const WINDOWS_ONLY_TEST_FILE = /\.(?:windows|win32)\.test\.tsx?$/
const TEST_FILE_NAME = /\.(?:test|spec|e2e|bench)\.[cm]?[jt]sx?$/

// Mirror literals must appear in runner sources; list manual rows each run so their lack of CI remains visible.
const NON_UNIT_TEST_RUNNERS = [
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
  ...['relay-edge', 'connector-wake', 'push-edge'].map((app) => ({
    name: `cloud ${app}`,
    include: [`cloud/apps/${app}/test/**/*.test.ts`],
    sources: [`cloud/apps/${app}/vitest.config.ts`],
    mirrors: ["include: ['test/**/*.test.ts']"]
  })),
  ...[
    'cloud/apps/relay-auth',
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

function collects({ include, within, exclude = [] }, file) {
  const matches = (glob) => path.matchesGlob(file, glob)
  return include.some(matches) && (!within || within.some(matches)) && !exclude.some(matches)
}

// Vite's default resolve.extensions, in its order.
const RESOLVE_EXTENSIONS = ['.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json']
const TS_SOURCE_TWINS = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts']
}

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
const require = createRequire(import.meta.url)
let compiler

function getTypeScript() {
  compiler ??= require('typescript-api')
  return compiler
}

function importedNames(source) {
  return getTypeScript()
    .preProcessFile(source, true, true)
    .importedFiles.map(({ fileName }) => fileName)
}

function importsOf(file, source, files, namesIn = importedNames) {
  return namesIn(source)
    .map((name) => resolveRuntimeImport(file, name, files))
    .filter((resolved) => resolved !== null)
}

// Transpile to match Vitest erasure of type-only/unused/typeof-import edges; verbatimModuleSyntax would add conservative false failures.
function runtimeImportsOf(file, source, files) {
  if (!TYPESCRIPT_FILE.test(file)) {
    return importsOf(file, source, files)
  }
  const ts = getTypeScript()
  const { outputText } = ts.transpileModule(source, {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
      jsx: ts.JsxEmit.Preserve
    },
    reportDiagnostics: false
  })
  return importsOf(file, outputText, files)
}

// A suite module (e.g. `Foo.case.spec.tsx`) is collected when a selected entry file imports it.
export function findUncollectedTestFiles(sources, runners, namesIn = importedNames) {
  const files = new Set(sources.keys())
  const selected = (file) => runners.some((runner) => collects(runner, file))
  const candidates = [...files].filter(
    (file) => isTestLike(file, sources.get(file)) && !selected(file)
  )
  if (candidates.length === 0) {
    return []
  }
  // Only source edges reaching candidate tests need slower transpilation; other edges cannot collect them.
  const importers = new Map()
  for (const file of files) {
    for (const imported of importsOf(file, sources.get(file), files, namesIn)) {
      importers.set(imported, (importers.get(imported) ?? new Set()).add(file))
    }
  }
  const reachesCandidate = new Set(candidates)
  for (const file of reachesCandidate) {
    for (const importer of importers.get(file) ?? []) {
      reachesCandidate.add(importer)
    }
  }
  const collected = new Set([...reachesCandidate].filter(selected))
  for (const file of collected) {
    for (const imported of runtimeImportsOf(file, sources.get(file), files)) {
      if (reachesCandidate.has(imported)) {
        collected.add(imported)
      }
    }
  }
  return candidates.filter((file) => !collected.has(file))
}

/** Paths the headless Node server job lists that select no unit test, so the job silently runs less. */
function findServerPathsWithoutTests(files) {
  return nodeServerTestPaths().filter(
    (listed) =>
      !files.some((file) => file.includes(listed) && collects({ include: UNIT_INCLUDE }, file))
  )
}

function trackedCodeFiles(root) {
  // Why git: worktrees and build output nest under the checkout, and only committed files matter.
  const stdout = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024
  })
  return stdout
    .split('\0')
    .filter((file) => CODE_FILE.test(file) && !file.split('/').includes('node_modules'))
}

function main(root) {
  const drift = findRunnerDrift(TEST_RUNNERS, (file) => {
    try {
      return readFileSync(path.join(root, file), 'utf8')
    } catch {
      return null
    }
  })
  const files = trackedCodeFiles(root)
  // Most trees need one pass for test registrations and no import graph.
  const sources = {
    keys: () => files.values(),
    get: (file) => readFileSync(path.join(root, file), 'utf8')
  }
  let cache
  const uncollected = findUncollectedTestFiles(sources, TEST_RUNNERS, (source) => {
    cache ??= openCloneResultCache(root, {
      name: 'test-runner-imports',
      disableVariable: 'ORCA_TEST_RUNNER_IMPORTS_CACHE',
      signature: () => analysisSignature(import.meta.filename, ['typescript-api']),
      maxEntries: 80_000
    })
    const key = hash('sha256', source, 'base64url')
    if (!cache.get(key)) {
      cache.set(key, importedNames(source))
    }
    return cache.get(key)
  })
  cache?.save()
  const unlistedWindowsTests = files.filter(
    (file) => WINDOWS_ONLY_TEST_FILE.test(file) && !WINDOWS_BOUNDARY_TESTS.includes(file)
  )
  const serverPathsWithoutTests = findServerPathsWithoutTests(files)
  for (const listed of serverPathsWithoutTests) {
    console.error(
      `The headless Node server job lists ${listed}, but no unit test matches it: update config/scripts/node-server/qualification/node-server-test-paths.mjs`
    )
  }
  for (const file of unlistedWindowsTests) {
    console.error(`No Windows job runs ${file}: add it to WINDOWS_BOUNDARY_TESTS`)
  }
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
  if (unlistedWindowsTests.length + serverPathsWithoutTests.length > 0) {
    return 1
  }
  for (const runner of TEST_RUNNERS.filter(({ manual }) => manual)) {
    const manual = files.filter((file) => collects(runner, file))
    console.log(`Manual only, no CI job: ${runner.name}: ${manual.join(', ')}`)
  }
  console.log('Every checked-in test file is collected by a test runner.')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd()))
}
