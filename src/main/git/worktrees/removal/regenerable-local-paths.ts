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
export const SYSTEM_FILE_NAMES: ReadonlySet<string> = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini'
])
const DISPOSABLE_FILE_NAMES: ReadonlySet<string> = new Set([...SYSTEM_FILE_NAMES, '.eslintcache'])
const DISPOSABLE_FILE_SUFFIXES = ['.pyc', '.pyo', '.tsbuildinfo', '.log']

export function isRegenerablePath(relativePath: string): boolean {
  const isDirectory = relativePath.endsWith('/')
  const segments = relativePath.split('/').filter((segment) => segment.length > 0)
  const name = segments.pop() ?? ''
  // Git collapses wholly ignored folders, so a listed env file sits beside source, not build output.
  const isEnvFile = !isDirectory && name.startsWith('.env')
  return (
    (!isEnvFile && segments.some((segment) => REGENERABLE_DIRECTORY_NAMES.has(segment))) ||
    isRegenerableEntry(name, isDirectory)
  )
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
