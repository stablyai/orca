import type { LanguageFamilyId } from './language-grammar-registry'
import type { PackageSubpathMode } from './package-subpath-targets'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'

const ECMASCRIPT_SUFFIXES = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mts',
  '.cts',
  '.mjs',
  '.cjs',
  '.d.ts',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
  '/index.d.ts',
  ''
] as const
const ECMASCRIPT_INDEX_SUFFIXES = ECMASCRIPT_SUFFIXES.filter((suffix) => suffix.startsWith('/'))
// `.`, `..`, `./foo/` and `./foo/..` name a folder, never a sibling file such as `foo.ts`.
const DIRECTORY_SPECIFIER = /(?:^|[\\/])\.{0,2}$/

const EXTENSION_CANDIDATES_BY_FAMILY: Record<LanguageFamilyId, readonly string[]> = {
  ecmascript: ECMASCRIPT_SUFFIXES,
  // CPython imports a package (`foo/__init__.py`) ahead of a same-named module (`foo.py`).
  python: ['/__init__.py', '.py', '/__init__.pyi', '.pyi', ''],
  // C++ includes frequently name extensionless headers (e.g. `#include "MyHeader"`).
  cpp: ['', '.h', '.hpp', '.hh', '.hxx', '.c', '.cpp'],
  go: [''],
  rust: ['.rs', '/mod.rs', ''],
  java: ['.java', ''],
  csharp: ['.cs', ''],
  ruby: ['.rb', ''],
  // PHP loads the exact name and never adds an extension.
  php: [''],
  bash: ['.sh', '.bash', '']
}

const ES_SUFFIX_SUBSTITUTIONS: Record<string, { sources: string[]; fallback: string[] }> = {
  '.mjs': { sources: ['.mts'], fallback: ['.d.mts'] },
  '.cjs': { sources: ['.cts'], fallback: ['.d.cts'] },
  '.js': { sources: ['.ts', '.tsx'], fallback: ['.d.ts'] },
  '.jsx': { sources: ['.tsx'], fallback: ['.ts', '.d.ts'] }
}

export const PYTHON_PACKAGE_INIT_PATH = /(?:^|\/)__init__\.pyi?$/

const MODULE_FILE_SUFFIXES: Partial<Record<LanguageFamilyId, readonly string[]>> = {
  python: ['.py', '/__init__.py', '.pyi', '/__init__.pyi'],
  rust: ['.rs', '/mod.rs']
}

/** True when `relPath` is module `name`'s own file (`name.py`, `name/__init__.py`, `name.rs`, `name/mod.rs`). */
export function isModuleFilePath(family: LanguageFamilyId, relPath: string, name: string): boolean {
  return (MODULE_FILE_SUFFIXES[family] ?? []).some((suffix) => {
    const fileTail = `${name}${suffix}`
    return relPath === fileTail || relPath.endsWith(`/${fileTail}`)
  })
}

/**
 * True when module file `relPath` exists under its exact on-disk name. Case-insensitive filesystems
 * report `Expr.rs` as existing when only `expr.rs` is on disk, so the module's own entry (`name.rs`, or
 * the `name` directory of `name/mod.rs`) must appear in its parent's listing.
 */
export async function isModuleFileExactlyOnDisk(
  family: LanguageFamilyId,
  worktreePath: string,
  relPath: string,
  listDir: ((dirPath: string) => Promise<readonly { name: string }[]>) | undefined
): Promise<boolean> {
  if (!listDir) {
    return false
  }
  const packageFile = MODULE_FILE_SUFFIXES[family]?.find(
    (suffix) => suffix.startsWith('/') && relPath.endsWith(suffix)
  )
  const entryRel = packageFile ? relPath.slice(0, -packageFile.length) : relPath
  const lastSlash = entryRel.lastIndexOf('/')
  const entryName = entryRel.slice(lastSlash + 1)
  const dirAbs =
    lastSlash === -1 ? worktreePath : joinWorktreePath(worktreePath, entryRel.slice(0, lastSlash))
  const entries = await listDir(dirAbs).catch(() => null)
  return entries?.some((entry) => entry.name === entryName) ?? false
}

/** Falls back to an ES import's path without its query or fragment (`?url`, `#x`) only when no file has the literal name. */
export async function resolveLiteralThenStrippedPath<T>(
  specifier: string,
  family: LanguageFamilyId,
  packageMode: PackageSubpathMode,
  resolvePath: (path: string) => Promise<T | null>,
  signal?: AbortSignal
): Promise<T | null> {
  const literalTarget = await resolvePath(specifier)
  if (literalTarget || signal?.aborted || family !== 'ecmascript' || packageMode !== 'import') {
    return literalTarget
  }
  const strippedPath = specifier.replace(/(?<=.)[?#].*/, '')
  return strippedPath === specifier ? null : resolvePath(strippedPath)
}

export function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier === '.' ||
    specifier === '..'
  )
}

const MAX_ANCESTOR_DEPTH = 64

/** The directories above a worktree-relative file, nearest first, ending with the root (`''`). */
export function listAncestorDirectories(relativePath: string): string[] {
  const parts = normalizePosixUnderRoot(relativePath)?.split('/').slice(0, -1) ?? []
  const dirs: string[] = []
  for (let depth = parts.length; depth > 0 && dirs.length < MAX_ANCESTOR_DEPTH; depth -= 1) {
    dirs.push(parts.slice(0, depth).join('/'))
  }
  return [...dirs, '']
}

/** Normalizes a POSIX relative path under the worktree root, rejecting null bytes, absolute/UNC/drive paths, and escapes above root. */
export function normalizePosixUnderRoot(
  rawPath: string,
  options?: { allowRoot?: boolean }
): string | null {
  if (!rawPath || rawPath.includes('\0')) {
    return null
  }
  const slashed = rawPath.replace(/\\/g, '/')
  if (slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) {
    return null
  }
  const stack: string[] = []
  for (const part of slashed.split('/')) {
    if (!part || part === '.') {
      continue
    }
    if (part === '..') {
      if (stack.length === 0) {
        return null
      }
      stack.pop()
      continue
    }
    stack.push(part)
  }
  if (stack.length > 0) {
    return stack.join('/')
  }
  return options?.allowRoot ? '' : null
}

export function buildEcmascriptIndexCandidates(directory: string): string[] {
  return ECMASCRIPT_INDEX_SUFFIXES.map((suffix) => `${directory}${suffix}`.replace(/^\//, ''))
}

/** Expands a normalized worktree-relative base path into ordered TS/JS candidate file paths. */
export function buildEcmascriptCandidatesForBase(
  resolvedBase: string,
  preferTypeScriptSource = false
): string[] {
  const suffixMatch = /\.(mjs|cjs|jsx|js)$/i.exec(resolvedBase)
  if (suffixMatch) {
    const ext = suffixMatch[0].toLowerCase()
    const stem = resolvedBase.slice(0, -ext.length)
    const { sources, fallback } = ES_SUFFIX_SUBSTITUTIONS[ext]
    const sourcePaths = sources.map((suffix) => stem + suffix)
    const literal = suffixMatch[0] === ext ? [resolvedBase] : [resolvedBase, stem + ext]
    // For foo.d.mjs, foo.d.mts is a declaration for foo.mjs, not its source.
    const sourceFirst = preferTypeScriptSource && !/\.d\.[mc]js$/i.test(resolvedBase)
    const result = sourceFirst ? [...sourcePaths, ...literal] : [...literal, ...sourcePaths]
    return result.concat(fallback.map((suffix) => stem + suffix))
  }

  const lastSegment = resolvedBase.slice(resolvedBase.lastIndexOf('/') + 1)
  const hasExplicitExtension = lastSegment.includes('.')
  const orderedSuffixes = hasExplicitExtension ? ['', ...ECMASCRIPT_SUFFIXES] : ECMASCRIPT_SUFFIXES
  const result: string[] = []
  const seen = new Set<string>()
  for (const suffix of orderedSuffixes) {
    const candidate = `${resolvedBase}${suffix}`
    if (!seen.has(candidate)) {
      seen.add(candidate)
      result.push(candidate)
    }
  }
  return result
}

/** Resolves a relative specifier to candidate worktree-relative POSIX paths (rejecting escapes above root). */
export function buildRelativeImportCandidates(
  currentRelativePath: string,
  specifier: string,
  family: LanguageFamilyId,
  passive = false
): string[] {
  const normalizedCurrent = currentRelativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const currentDirParts = normalizedCurrent.split('/').slice(0, -1)

  if (family === 'ecmascript' && DIRECTORY_SPECIFIER.test(specifier)) {
    const directory = resolvePosixRelativeSpecifier(currentDirParts, specifier, { allowRoot: true })
    return directory === null ? [] : buildEcmascriptIndexCandidates(directory)
  }

  // Dots alone name the enclosing package, even when it is the workspace root.
  if (family === 'python' && /^\.+$/.test(specifier)) {
    const init = resolvePythonRelativeSpecifier(currentDirParts, `${specifier}__init__`)
    if (!init) {
      return []
    }
    return passive ? [`${init}.py`] : [`${init}.py`, `${init}.pyi`]
  }

  const resolvedBase =
    family === 'python'
      ? resolvePythonRelativeSpecifier(currentDirParts, specifier)
      : resolvePosixRelativeSpecifier(currentDirParts, specifier)

  if (!resolvedBase) {
    return []
  }

  if (family === 'ecmascript') {
    return buildEcmascriptCandidatesForBase(
      resolvedBase,
      /\.(?:tsx?|[mc]ts)$/i.test(normalizedCurrent)
    )
  }

  const lastSegment = resolvedBase.slice(resolvedBase.lastIndexOf('/') + 1)
  const hasExplicitExtension = lastSegment.includes('.')
  const extensions = EXTENSION_CANDIDATES_BY_FAMILY[family] ?? ['']
  const orderedSuffixes = hasExplicitExtension ? ['', ...extensions] : extensions

  const result: string[] = []
  const seen = new Set<string>()
  for (const suffix of orderedSuffixes) {
    if (passive && suffix === '/__init__.pyi') {
      continue
    }
    const candidate = `${resolvedBase}${suffix}`
    if (!seen.has(candidate)) {
      seen.add(candidate)
      result.push(candidate)
    }
  }
  return result
}

function resolvePosixRelativeSpecifier(
  baseDirParts: string[],
  specifier: string,
  options?: { allowRoot?: boolean }
): string | null {
  const combined = [...baseDirParts, ...specifier.replace(/\\/g, '/').split('/')].join('/')
  return normalizePosixUnderRoot(combined, options)
}

function resolvePythonRelativeSpecifier(baseDirParts: string[], specifier: string): string | null {
  if (specifier.includes('/') || specifier.includes('\\') || specifier.includes('\0')) {
    return null
  }
  const dotsMatch = /^(\.+)(.*)$/.exec(specifier)
  if (!dotsMatch) {
    return null
  }
  const leadingDots = dotsMatch[1].length
  const moduleRest = dotsMatch[2]
  const stack = [...baseDirParts]
  for (let i = 1; i < leadingDots; i += 1) {
    if (stack.length === 0) {
      return null
    }
    stack.pop()
  }
  if (moduleRest) {
    for (const segment of moduleRest.split('.')) {
      if (segment) {
        stack.push(segment)
      }
    }
  }
  return stack.length > 0 ? normalizePosixUnderRoot(stack.join('/')) : null
}

/** Joins a worktree root (POSIX or Windows) with a worktree-relative POSIX path. */
export function joinWorktreePath(worktreePath: string, relativePath: string): string {
  const useBackslash =
    (/^[a-zA-Z]:[\\/]/.test(worktreePath) || worktreePath.startsWith('\\\\')) &&
    worktreePath.includes('\\')
  const sep = useBackslash ? '\\' : '/'
  const trimmedRoot = worktreePath.replace(/[\\/]+$/, '')
  const trimmedRel = relativePath.replace(/^[\\/]+/, '')
  const normalizedRel = useBackslash ? trimmedRel.replace(/\//g, '\\') : trimmedRel
  return `${trimmedRoot}${sep}${normalizedRel}`
}

/** Target for the start of a whole module, which has no declaration line to preview. */
export function toModuleStartTarget(module: {
  filePath: string
  relativePath: string
}): SymbolDefinitionTarget {
  return {
    filePath: module.filePath,
    relativePath: module.relativePath,
    line: 1,
    column: 1,
    endLine: 1,
    endColumn: 1,
    isModule: true
  }
}

export async function resolveFirstExistingCandidatePaths(
  worktreePath: string,
  relCandidates: readonly string[],
  pathsExist: (filePaths: string[]) => Promise<boolean[]>,
  readFile?: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
): Promise<{ filePath: string; relativePath: string } | null> {
  if (relCandidates.length === 0) {
    return null
  }
  const absCandidates = relCandidates.map((rel) => joinWorktreePath(worktreePath, rel))
  const existsFlags = await pathsExist(absCandidates).catch(() => [])
  for (let i = 0; i < existsFlags.length; i += 1) {
    if (!existsFlags[i]) {
      continue
    }
    const rel = relCandidates[i]
    const abs = absCandidates[i]
    const lastSeg = rel.slice(rel.lastIndexOf('/') + 1)
    // A bare extensionless hit can be a directory (e.g. `./widgets`); verify it is readable as a file.
    if (!lastSeg.includes('.') && readFile) {
      const probe = await readFile(abs).catch(() => null)
      if (!probe) {
        continue
      }
    }
    return { filePath: abs, relativePath: rel }
  }
  return null
}
