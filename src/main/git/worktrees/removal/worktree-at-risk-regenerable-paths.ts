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
const LOSSLESS_DISPOSABLE_FILE_SUFFIXES = ['.pyc', '.pyo', '.tsbuildinfo']

export function isRegenerablePath(relativePath: string, preserveLogFiles: boolean): boolean {
  const isDirectory = relativePath.endsWith('/')
  const segments = relativePath.split('/').filter((segment) => segment.length > 0)
  const name = segments.pop() ?? ''
  return (
    segments.some((segment) => REGENERABLE_DIRECTORY_NAMES.has(segment)) ||
    isRegenerableEntry(name, isDirectory, preserveLogFiles)
  )
}

export function isRegenerableEntry(
  name: string,
  isDirectory: boolean,
  preserveLogFiles: boolean
): boolean {
  return isDirectory
    ? REGENERABLE_DIRECTORY_NAMES.has(name)
    : isDisposableFileName(name, preserveLogFiles)
}

function isDisposableFileName(name: string, preserveLogFiles: boolean): boolean {
  const suffixes = preserveLogFiles ? LOSSLESS_DISPOSABLE_FILE_SUFFIXES : DISPOSABLE_FILE_SUFFIXES
  return DISPOSABLE_FILE_NAMES.has(name) || suffixes.some((suffix) => name.endsWith(suffix))
}
