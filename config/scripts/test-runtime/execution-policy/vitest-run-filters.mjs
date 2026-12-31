import { isAbsolute, relative, resolve } from 'node:path'
import { parseCLI } from 'vitest/node'
import {
  listUnitTestFiles,
  UNIT_ROOT,
  walkUnitRoots
} from '../sqlite-admission/vitest-sqlite-runtime-scan.mjs'

const DOT_PATH_TEST = /\/\..*\.test\.\w+$/
const VITEST_ENTRY = /[\\/]vitest[\\/]vitest\.mjs$/
// Options that cannot widen the run past its filters. Any other option scans every file.
const SCOPE_NEUTRAL_OPTIONS = new Set([
  '--',
  'allowOnly',
  'bail',
  'c',
  'color',
  'config',
  'disableConsoleIntercept',
  'fileParallelism',
  'hideSkippedTests',
  'hookTimeout',
  'includeTaskLocation',
  'logHeapUsage',
  'maxWorkers',
  'outputFile',
  'passWithNoTests',
  'printConsoleTrace',
  'reporter',
  'retry',
  'run',
  'silent',
  't',
  'testNamePattern',
  'testTimeout',
  'u',
  'update'
])

/** Positional filters of a one-shot `vitest run`, or undefined when it may select any file. */
export function parseRunFilters(args) {
  if (args[0] !== 'run') {
    return undefined
  }
  try {
    const { filter, options } = parseCLI(['vitest', ...args])
    if (!filter.length || !filter.every((item) => typeof item === 'string' && item.length > 0)) {
      return undefined
    }
    return Object.entries(options).every(([name, value]) =>
      // The dashed spelling can consume a filename as its value.
      name === 'dangerouslyIgnoreUnhandledErrors'
        ? typeof value === 'boolean'
        : SCOPE_NEUTRAL_OPTIONS.has(name)
    )
      ? filter
      : undefined
  } catch {
    return undefined
  }
}

// Normalize paths once per filter. A changed run can pass hundreds of paths against thousands of tests.
function createRunFilter(filters) {
  const cwd = process.cwd()
  const substrings = new Set()
  const absolutePrefixes = []
  for (const raw of filters) {
    // Vitest accepts both a literal filename and a :line suffix.
    for (const filter of new Set([raw, raw.replace(/(?::\d+)+$/, '')])) {
      const slashed = filter.replaceAll('\\', '/')
      if (isAbsolute(filter)) {
        absolutePrefixes.push(slashed)
      }
      substrings.add(slashed.toLowerCase())
      substrings.add(relative(cwd, filter).replaceAll('\\', '/').toLowerCase())
    }
  }
  const needles = [...substrings]
  return (file) => {
    const testFile = file.toLowerCase()
    if (needles.some((needle) => testFile.includes(needle))) {
      return true
    }
    if (absolutePrefixes.length === 0) {
      return false
    }
    const absolute = resolve(UNIT_ROOT, file).replaceAll('\\', '/')
    return absolutePrefixes.some((prefix) => absolute.startsWith(prefix))
  }
}

/**
 * Unit test files this process's own command line can select, or undefined for all of them.
 * May include extra files, since Vitest filters again; it must never miss one.
 */
export function selectedUnitFiles(argv = process.argv) {
  // Every root-relative glob in the config resolves from the working directory.
  if (!VITEST_ENTRY.test(argv[1] ?? '') || process.cwd() !== UNIT_ROOT) {
    return undefined
  }
  const filters = parseRunFilters(argv.slice(2))
  if (!filters) {
    return undefined
  }
  const paths = walkUnitRoots()
  // Vitest follows linked directories and matches dotfiles; this walk's file list does neither.
  if (paths.some((path) => path.endsWith('/') || DOT_PATH_TEST.test(path))) {
    return undefined
  }
  const files = listUnitTestFiles(paths).filter(createRunFilter(filters))
  // Selected paths become include patterns, so none may hold a glob metacharacter.
  return files.every((file) => /^[\w./-]+$/.test(file)) ? files : undefined
}
