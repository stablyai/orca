import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { isDocsOnlyPath } from '../../workflow/source-routing/pr-code-change-scope.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'

// Mirrors forceRerunTriggers in config/vitest.config.ts: one such path in a `related` run selects
// every test. That full run is CI's job; locally these paths run only their own colocated tests.
const FULL_SUITE_TRIGGER =
  /(?:^|\/)(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vitest\.config\.[^/]+|vite\.config\.[^/]+)$|(?:^|\/)(?:config|patches)\/|^src\/packages\//
// Only module-graph files can make Vitest's `related` selection meaningful.
const IMPORTABLE = /\.(?:[cm]?[jt]sx?|json|css|scss|svg|html|wasm|ya?ml|txt|sql)$/
const COLOCATED_TEST_STEMS = new Map([
  ['config/scripts/preflight/changed-checks/check-changed-mobile-tests.mjs', 'check-changed'],
  // The collector's rules live beside it; their fixture suite is the collector's.
  [
    'config/scripts/static-analysis/ratchets/react-compiler/mobile-module-graph.mjs',
    'check-mobile-react-compiler-hazard-ratchet'
  ],
  [
    'config/scripts/static-analysis/ratchets/react-compiler/react-compiler-render-ownership-hazards.mjs',
    'check-mobile-react-compiler-hazard-ratchet'
  ]
])

// Why: `vitest related` follows the whole import graph; a leaf module under src/main reaches
// ~1,800 test files through app entry points. CI runs the full suite, so locally only tests that
// name a changed module are worth their CPU.
const UNIT_TEST_FILE = /\.test\.[cm]?[jt]sx?$/
const SCRIPT_EXTENSION = /\.[cm]?[jt]sx?$/
const SPECIFIER =
  /(?:from|import|require|mock|importActual|importOriginal|doMock)\s*\(?\s*['"]([^'"\n]+)['"]/g

function moduleKey(file) {
  const withoutExtension = SCRIPT_EXTENSION.test(file) ? file.replace(SCRIPT_EXTENSION, '') : file
  return withoutExtension.replace(/\/index$/, '')
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// One `git grep` pattern for specifiers ending in a changed module's name (`dir` or `dir/index`).
function importerPattern(files) {
  const names = new Set()
  for (const file of files) {
    names.add(escapeRegExp(path.posix.basename(moduleKey(file))))
    names.add(escapeRegExp(path.posix.basename(file).replace(SCRIPT_EXTENSION, '')))
  }
  return `['"/](${[...names].join('|')})(\\.[cm]?[jt]sx?)?['"]`
}

// These aliases belong to mobile/vitest.config.ts, not the desktop import graph.
function testImportPath(testFile, specifier) {
  if (testFile.startsWith('mobile/')) {
    if (specifier.startsWith('@orca/test-host/')) {
      return `src/${specifier.slice('@orca/test-host/'.length)}`
    }
    if (specifier.startsWith('@orca/test-mobile/')) {
      return `mobile/src/${specifier.slice('@orca/test-mobile/'.length)}`
    }
  }
  return sourceImportPath(testFile, specifier)
}

/** Test files whose own imports or mocks name one of `changed` (one hop, no transitive fan-out). */
function selectImportingTests(root, changed, candidates) {
  const keys = new Set(changed.map(moduleKey))
  const selected = []
  for (const testFile of candidates) {
    const source = readFileSync(path.join(root, testFile), 'utf8')
    for (const match of source.matchAll(SPECIFIER)) {
      const resolved = testImportPath(testFile, match[1])
      if (resolved && keys.has(moduleKey(resolved))) {
        selected.push(testFile)
        break
      }
    }
  }
  return selected
}

export function isUnitTestFile(file) {
  return UNIT_TEST_FILE.test(file)
}

// `related` paths go through Vitest's import graph; `colocated` are explicit test files, either
// changed tests under a trigger path or the `<stem>.test.*` / `<stem>.*.test.*` siblings of one.
export function splitUnitTestInputs(files, listDirectory = () => []) {
  const related = files.filter(
    (file) => IMPORTABLE.test(file) && !FULL_SUITE_TRIGGER.test(file) && !isDocsOnlyPath(file)
  )
  const colocated = new Set()
  for (const file of files.filter((candidate) => FULL_SUITE_TRIGGER.test(candidate))) {
    if (isUnitTestFile(file)) {
      colocated.add(file)
      continue
    }
    const slash = file.lastIndexOf('/')
    const directory = file.slice(0, slash + 1)
    const stem = COLOCATED_TEST_STEMS.get(file) ?? file.slice(slash + 1).replace(/\.[^.]+$/, '')
    for (const name of listDirectory(directory).map(String)) {
      if (isUnitTestFile(name) && name.startsWith(`${stem}.`)) {
        colocated.add(directory + name)
      }
    }
  }
  return { related, colocated: [...colocated].sort() }
}

function grepTestFiles(root, { mobileOnly, includeUntracked }, syntax, pattern) {
  return spawnSync(
    'git',
    [
      'grep',
      '--no-color',
      ...(includeUntracked ? ['--untracked', '--no-recurse-submodules'] : []),
      '-l',
      '-z',
      syntax,
      '-e',
      pattern,
      '--',
      ...(mobileOnly
        ? [':(glob)mobile/**/*.test.*']
        : [
            '*.test.ts',
            '*.test.tsx',
            '*.test.mts',
            '*.test.cts',
            '*.test.js',
            '*.test.mjs',
            '*.test.cjs',
            '*.test.jsx'
          ])
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
}

// Changed tests plus tests that import a changed module; transitive fan-out stays with CI.
function selectDirectTests(root, related, options) {
  const direct = new Set(related.filter(isUnitTestFile))
  const sources = related.filter((file) => !isUnitTestFile(file))
  if (sources.length === 0) {
    return { files: [...direct], error: null }
  }
  const pattern = importerPattern(sources)
  // Long alternations are slow on macOS. Git may be built without PCRE support.
  const preferPcre = process.platform === 'darwin'
  let grep = grepTestFiles(root, options, preferPcre ? '-P' : '-E', pattern)
  if (preferPcre && grep.status !== null && grep.status > 1) {
    grep = grepTestFiles(root, options, '-E', pattern)
  }
  // Why: status 1 means no match; anything else is a grep failure, so fall back to the import graph.
  if (grep.status !== 0 && grep.status !== 1) {
    return {
      files: null,
      error: (grep.stderr || grep.error?.message || `git grep exited ${grep.status}`).trim()
    }
  }
  const candidates = (grep.stdout ?? '').split('\0').filter(isUnitTestFile)
  for (const file of selectImportingTests(root, sources, candidates)) {
    direct.add(file)
  }
  return { files: [...direct], error: null }
}

export function selectUnitTests(root, inputs, { transitive, includeUntracked } = {}) {
  const related = inputs.related.filter((file) => existsSync(path.join(root, file)))
  const colocated = inputs.colocated.filter((file) => existsSync(path.join(root, file)))
  // The root import graph excludes mobile, so --related still needs mobile's direct importers.
  const selection = selectDirectTests(root, related, { mobileOnly: transitive, includeUntracked })
  const explicit = [
    ...new Set([...(selection.files ?? related.filter(isUnitTestFile)), ...colocated])
  ].sort()
  return { related, colocated, explicit, error: selection.error }
}
