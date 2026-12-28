import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'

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

/** Test files whose own imports or mocks name one of `changed` (one hop, no transitive fan-out). */
function selectImportingTests(changed, candidates) {
  const keys = new Set(changed.map(moduleKey))
  const selected = []
  for (const [testFile, source] of candidates) {
    for (const match of source.matchAll(SPECIFIER)) {
      const resolved = sourceImportPath(testFile, match[1])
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

// Changed tests plus tests that import a changed module; transitive fan-out stays with CI.
function selectDirectTests(root, related, { mobileOnly, includeUntracked }) {
  const direct = new Set(related.filter(isUnitTestFile))
  const sources = related.filter((file) => !isUnitTestFile(file))
  if (sources.length === 0) {
    return { files: [...direct], error: null }
  }
  const grep = spawnSync(
    'git',
    [
      'grep',
      '--no-color',
      ...(includeUntracked ? ['--untracked', '--no-recurse-submodules'] : []),
      '-l',
      '-z',
      '-E',
      '-e',
      importerPattern(sources),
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
  // Why: status 1 means no match; anything else is a grep failure, so fall back to the import graph.
  if (grep.status !== 0 && grep.status !== 1) {
    return {
      files: null,
      error: (grep.stderr || grep.error?.message || `git grep exited ${grep.status}`).trim()
    }
  }
  const candidates = (grep.stdout ?? '')
    .split('\0')
    .filter((file) => isUnitTestFile(file))
    .map((file) => [file, readFileSync(path.join(root, file), 'utf8')])
  for (const file of selectImportingTests(sources, candidates)) {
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
