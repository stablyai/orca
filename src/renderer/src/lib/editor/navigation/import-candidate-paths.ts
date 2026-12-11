import type { LanguageFamilyId } from './language-grammar-registry'

const EXTENSION_CANDIDATES_BY_FAMILY: Record<LanguageFamilyId, readonly string[]> = {
  ecmascript: [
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
  ],
  python: ['.py', '.pyi', '/__init__.py', ''],
  cpp: ['.h', '.hpp', '.hh', '.hxx', '.c', '.cpp', ''],
  go: [''],
  rust: ['.rs', '/mod.rs', ''],
  java: ['.java', ''],
  csharp: ['.cs', ''],
  ruby: ['.rb', ''],
  php: ['.php', ''],
  bash: ['.sh', '.bash', '']
}

const ES_SUFFIX_SUBSTITUTIONS: Record<string, readonly string[]> = {
  '.mjs': ['.mjs', '.mts', '.d.mts'],
  '.cjs': ['.cjs', '.cts', '.d.cts'],
  '.js': ['.js', '.ts', '.tsx', '.d.ts'],
  '.jsx': ['.jsx', '.tsx', '.ts', '.d.ts']
}

export function isRelativeSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier === '.' ||
    specifier === '..'
  )
}

/** Resolves a relative specifier to candidate worktree-relative POSIX paths (rejecting escapes above root). */
export function buildRelativeImportCandidates(
  currentRelativePath: string,
  specifier: string,
  family: LanguageFamilyId
): string[] {
  const normalizedCurrent = currentRelativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const currentDirParts = normalizedCurrent.split('/').slice(0, -1)

  const resolvedBase =
    family === 'python'
      ? resolvePythonRelativeSpecifier(currentDirParts, specifier)
      : resolvePosixRelativeSpecifier(currentDirParts, specifier)

  if (!resolvedBase) {
    return []
  }

  // TypeScript ESM imports use explicit `.js`/`.mjs`/`.cjs` suffixes that map to suffix-specific `.ts`/`.mts`/`.cts` sources.
  if (family === 'ecmascript') {
    const suffixMatch = /\.(mjs|cjs|jsx|js)$/i.exec(resolvedBase)
    if (suffixMatch) {
      const ext = suffixMatch[0].toLowerCase()
      const stem = resolvedBase.slice(0, -ext.length)
      const substitutions = ES_SUFFIX_SUBSTITUTIONS[ext] ?? [ext]
      return substitutions.map((sub) => `${stem}${sub}`)
    }
  }

  const lastSegment = resolvedBase.slice(resolvedBase.lastIndexOf('/') + 1)
  const hasExplicitExtension = lastSegment.includes('.')
  const extensions = EXTENSION_CANDIDATES_BY_FAMILY[family] ?? ['']
  const orderedSuffixes = hasExplicitExtension ? ['', ...extensions] : extensions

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

function resolvePosixRelativeSpecifier(baseDirParts: string[], specifier: string): string | null {
  const stack = [...baseDirParts]
  const rawParts = specifier.replace(/\\/g, '/').split('/')
  for (const part of rawParts) {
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
  return stack.length > 0 ? stack.join('/') : null
}

function resolvePythonRelativeSpecifier(baseDirParts: string[], specifier: string): string | null {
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
  return stack.length > 0 ? stack.join('/') : null
}

/** Joins a worktree root (POSIX or Windows) with a worktree-relative POSIX path. */
export function joinWorktreePath(worktreePath: string, relativePath: string): string {
  const isWindowsRoot = /^[a-zA-Z]:[\\/]/.test(worktreePath) || worktreePath.startsWith('\\\\')
  const sep = isWindowsRoot ? '\\' : '/'
  const trimmedRoot = worktreePath.replace(/[\\/]+$/, '')
  const trimmedRel = relativePath.replace(/^[\\/]+/, '')
  const normalizedRel = isWindowsRoot ? trimmedRel.replace(/\//g, '\\') : trimmedRel
  return `${trimmedRoot}${sep}${normalizedRel}`
}

export async function resolveFirstExistingRelativeImport(
  worktreePath: string,
  currentRelativePath: string,
  specifier: string,
  family: LanguageFamilyId,
  pathsExist: (filePaths: string[]) => Promise<boolean[]>,
  readFile?: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
): Promise<{ filePath: string; relativePath: string } | null> {
  const relCandidates = buildRelativeImportCandidates(currentRelativePath, specifier, family)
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
