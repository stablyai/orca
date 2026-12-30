import { readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

// vitest-shared-worker-file-reset.mjs undoes mocks, timers, stubs, env and cwd after each file.
// These can't be undone between files, so a file that uses them keeps its own worker.
const ISOLATION_REQUIRING_API = new RegExp(
  [
    // Opt-out for a file whose state leaks in ways the reset cannot see.
    String.raw`@orca-isolated-worker\b`,
    String.raw`\bvi\.(?:doMock|unmock|doUnmock|resetModules)\(`,
    String.raw`@vitest-environment\s+(?!node\b)`,
    String.raw`\bglobalThis(?:\.\w+|\[[^\]]+\])\s*=[^=]`,
    String.raw`\bObject\.defineProperty\(\s*(?:globalThis|process|navigator|window|document)\b`
  ].join('|')
)
const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.mjs', '.js']

function isFile(path) {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
  } catch {
    return false
  }
}

function withSourceExtension(stem) {
  if (/[\\/]node_modules[\\/]/.test(stem)) {
    return null
  }
  for (const extension of SOURCE_EXTENSIONS) {
    const candidate = stem + extension
    if (isFile(candidate)) {
      return candidate
    }
  }
  return null
}

function resolveLocal(fromFile, specifier, aliases) {
  let base = null
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    base = resolve(dirname(fromFile), specifier)
  } else {
    const alias = aliases.find(({ find }) => specifier === find || specifier.startsWith(`${find}/`))
    if (!alias) {
      return null
    }
    base = join(alias.replacement, specifier.slice(alias.find.length))
  }
  if (!/[\\/]node_modules[\\/]/.test(base) && isFile(base)) {
    return base
  }
  const stem = base.replace(/\.[cm]?jsx?$/, '')
  return withSourceExtension(stem) ?? withSourceExtension(join(base, 'index'))
}

/**
 * Returns the test files (root-relative, forward slashes) that can share a worker's module cache.
 * Only the test file and the test-support files it imports are scanned, not production modules.
 */
export function filesSafeToShareWorker(root, files, aliases = []) {
  // A file ignored as an import may still need isolation when selected as a test.
  const nonTestSupport = new Set()
  const importers = new Map()
  const isolated = new Set()
  const scan = (file, imported = false) => {
    if (imported && nonTestSupport.has(file)) {
      return null
    }
    const known = importers.get(file)
    if (known) {
      return known
    }
    const source = readFileSync(file, 'utf8')
    const isTestSupport =
      /(?:[.-]test[-.](?:fixture|support)|-test-harness)\.[cm]?[jt]sx?$/.test(file) ||
      /\bfrom\s+['"]vitest['"]/.test(source)
    if (!isTestSupport) {
      nonTestSupport.add(file)
      if (imported) {
        return null
      }
    }

    const parents = []
    importers.set(file, parents)
    if (ISOLATION_REQUIRING_API.test(source)) {
      isolated.add(file)
      return parents
    }
    for (const match of source.matchAll(IMPORT_SPECIFIER)) {
      const target = resolveLocal(file, match[1], aliases)
      const targetImporters = target && scan(target, true)
      if (!targetImporters) {
        continue
      }
      if (isolated.has(target)) {
        isolated.add(file)
        break
      }
      targetImporters.push(file)
    }
    return parents
  }
  const tests = files.map((file) => resolve(root, file)).filter(isFile)
  for (const file of tests) {
    scan(file)
  }
  // A cycle may be visited before a later import requires isolation. Propagate back to every importer.
  for (const file of isolated) {
    for (const importer of importers.get(file)) {
      isolated.add(importer)
    }
  }
  return tests
    .filter((file) => !isolated.has(file))
    .map((file) => relative(root, file).replaceAll('\\', '/'))
}

// Vitest checks every path against every pattern. Keep the root literal so it can prune other trees.
export function workerFilePatterns(files) {
  const patterns = []
  const byRoot = Map.groupBy(files, (file) => file.slice(0, file.indexOf('/') + 1))
  for (const [root, paths] of byRoot) {
    for (let i = 0; i < paths.length; i += 128) {
      const batch = paths.slice(i, i + 128)
      const choices = batch.map((file) => file.slice(root.length)).join(',')
      // Keep metacharacters and patterns near picomatch's 64 KiB limit out of brace expansion.
      if (
        batch.length === 1 ||
        choices.length > 32_768 ||
        batch.some((file) => !/^[\w./-]+$/.test(file) || file.includes('..'))
      ) {
        patterns.push(...batch)
      } else {
        patterns.push(`${root}{${choices}}`)
      }
    }
  }
  return patterns
}
