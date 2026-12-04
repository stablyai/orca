// Dependency, build and cache output that a fresh checkout regenerates.
const REGENERABLE_DIRECTORY_NAMES: ReadonlySet<string> = new Set([
  'node_modules',
  'bower_components',
  '.pnpm-store',
  '.yarn',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.angular',
  '.expo',
  '.output',
  '.vite',
  '.turbo',
  '.parcel-cache',
  '.cache',
  'target',
  '.gradle',
  '.dart_tool',
  'Pods',
  'vendor',
  '_build',
  '.terraform',
  'DerivedData',
  '.build',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.tox',
  'coverage',
  '.nyc_output'
])
const DISPOSABLE_FILE_NAMES: ReadonlySet<string> = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '.eslintcache'
])
const DISPOSABLE_FILE_SUFFIXES = ['.pyc', '.pyo', '.tsbuildinfo', '.log']

export function isRegenerablePath(
  relativePath: string,
  extraPatterns?: readonly string[]
): boolean {
  const isDirectory = relativePath.endsWith('/')
  const segments = relativePath.split('/').filter((segment) => segment.length > 0)
  const name = segments.at(-1) ?? ''
  if (
    segments.slice(0, -1).some((segment) => REGENERABLE_DIRECTORY_NAMES.has(segment)) ||
    isRegenerableEntry(name, isDirectory)
  ) {
    return true
  }
  if (!extraPatterns || extraPatterns.length === 0 || segments.length === 0) {
    return false
  }
  return extraPatterns.some((pattern) => matchesRegenerablePattern(segments, pattern))
}

export function isRegenerableEntry(name: string, isDirectory: boolean): boolean {
  return isDirectory ? REGENERABLE_DIRECTORY_NAMES.has(name) : isDisposableFileName(name)
}

function isDisposableFileName(name: string): boolean {
  return (
    DISPOSABLE_FILE_NAMES.has(name) ||
    DISPOSABLE_FILE_SUFFIXES.some((suffix) => name.endsWith(suffix))
  )
}

function matchesRegenerablePattern(pathSegments: readonly string[], rawPattern: string): boolean {
  const pattern = rawPattern
    .replaceAll('\\', '/')
    .replaceAll(/\/+/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/\/+$/, '')
  if (!pattern) {
    return false
  }
  if (!pattern.includes('/')) {
    return pathSegments.some((segment) => matchGlobSegment(pattern, segment))
  }
  const patternSegments = pattern.split('/').filter((segment) => segment.length > 0)
  if (patternSegments.length === 0) {
    return false
  }
  for (let len = 1; len <= pathSegments.length; len += 1) {
    if (matchGlobSegments(patternSegments, pathSegments.slice(0, len))) {
      return true
    }
  }
  return false
}

function matchGlobSegments(pattern: readonly string[], target: readonly string[]): boolean {
  let p = 0
  let t = 0
  let starP = -1
  let starT = 0
  while (t < target.length) {
    if (p < pattern.length && pattern[p] === '**') {
      starP = p
      starT = t
      p += 1
    } else if (p < pattern.length && matchGlobSegment(pattern[p], target[t])) {
      p += 1
      t += 1
    } else if (starP !== -1) {
      starT += 1
      t = starT
      p = starP + 1
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern[p] === '**') {
    p += 1
  }
  return p === pattern.length
}

function matchGlobSegment(pattern: string, value: string): boolean {
  let p = 0
  let v = 0
  let starP = -1
  let starV = 0
  while (v < value.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === value[v])) {
      p += 1
      v += 1
    } else if (p < pattern.length && pattern[p] === '*') {
      starP = p
      starV = v
      p += 1
    } else if (starP !== -1) {
      starV += 1
      v = starV
      p = starP + 1
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern[p] === '*') {
    p += 1
  }
  return p === pattern.length
}
