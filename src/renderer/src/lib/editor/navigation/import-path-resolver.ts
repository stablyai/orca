import type { LanguageFamilyId } from './language-grammar-registry'

export type ImportSpecifierAtCursor = {
  specifier: string
  /** 1-based start column of the specifier text inside the line. */
  startColumn: number
  /** 1-based end column (exclusive) of the specifier text inside the line. */
  endColumn: number
}

export type LocalSymbolImport = {
  /** Relative import specifier, e.g. `./utils` or `../types`. */
  specifier: string
  /** Original exported name to search for in the target file (handles `as` aliases). */
  importedName: string
}

const ES_IMPORT_EXPORT_LINE =
  /(?:\b(?:import|export)\b[^'"]*?\bfrom\s*|(?:\bimport|\brequire)\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\1/g

const CPP_INCLUDE_LINE = /^\s*#\s*include\s*"([^"\n]+)"/

const PYTHON_RELATIVE_FROM_LINE = /^\s*from\s+(\.+[\w.]*)\s+import\s+/

const ES_NAMED_IMPORT_STATEMENT =
  /\b(?:import|export)\s+(?:type\s+)?((?:[$\w]+\s*,\s*)?\{[^};]*\}|[$\w]+)\s+from\s+['"]([^'"\n]+)['"]/g

const PYTHON_FROM_IMPORT_STATEMENT = /^\s*from\s+(\.+[\w.]*)\s+import\s+(?:\(([^)]*)\)|([^\n#]+))/gm

const EXTENSION_CANDIDATES_BY_FAMILY: Record<LanguageFamilyId, readonly string[]> = {
  ecmascript: [
    '',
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
    '/index.d.ts'
  ],
  python: ['', '.py', '.pyi', '/__init__.py'],
  cpp: ['', '.h', '.hpp', '.hh', '.hxx', '.c', '.cpp'],
  go: [''],
  rust: ['', '.rs', '/mod.rs'],
  java: ['', '.java'],
  csharp: ['', '.cs'],
  ruby: ['', '.rb'],
  php: ['', '.php'],
  bash: ['', '.sh', '.bash']
}

/** Extracts a relative import/include path when the 1-based column falls inside it. */
export function extractImportSpecifierAtColumn(
  lineText: string,
  column: number,
  family: LanguageFamilyId
): ImportSpecifierAtCursor | null {
  if (family === 'ecmascript') {
    for (const match of lineText.matchAll(ES_IMPORT_EXPORT_LINE)) {
      const specifier = match[2]
      if (!specifier || !isRelativeSpecifier(specifier)) {
        continue
      }
      const matchStart = match.index ?? 0
      const specifierOffset = match[0].lastIndexOf(specifier)
      if (specifierOffset === -1) {
        continue
      }
      const startColumn = matchStart + specifierOffset + 1
      const endColumn = startColumn + specifier.length
      if (column >= startColumn && column <= endColumn) {
        return { specifier, startColumn, endColumn }
      }
    }
    return null
  }

  if (family === 'cpp') {
    const match = CPP_INCLUDE_LINE.exec(lineText)
    if (!match?.[1]) {
      return null
    }
    const specifier = match[1]
    const startColumn = match.index + match[0].lastIndexOf(specifier) + 1
    const endColumn = startColumn + specifier.length
    if (column >= startColumn && column <= endColumn) {
      return { specifier, startColumn, endColumn }
    }
    return null
  }

  if (family === 'python') {
    const match = PYTHON_RELATIVE_FROM_LINE.exec(lineText)
    if (!match?.[1]) {
      return null
    }
    const specifier = match[1]
    const startColumn = match.index + match[0].indexOf(specifier) + 1
    const endColumn = startColumn + specifier.length
    if (column >= startColumn && column <= endColumn) {
      return { specifier, startColumn, endColumn }
    }
    return null
  }

  return null
}

/** Finds a relative import in `sourceText` that binds `symbolName` locally. */
export function findLocalSymbolImport(
  sourceText: string,
  symbolName: string,
  family: LanguageFamilyId
): LocalSymbolImport | null {
  if (!symbolName || !sourceText.includes(symbolName)) {
    return null
  }

  if (family === 'ecmascript') {
    for (const match of sourceText.matchAll(ES_NAMED_IMPORT_STATEMENT)) {
      const clause = match[1]?.trim()
      const specifier = match[2]
      if (!clause || !specifier || !isRelativeSpecifier(specifier)) {
        continue
      }
      const importedName = matchEsImportClause(clause, symbolName)
      if (importedName) {
        return { specifier, importedName }
      }
    }
    return null
  }

  if (family === 'python') {
    for (const match of sourceText.matchAll(PYTHON_FROM_IMPORT_STATEMENT)) {
      const specifier = match[1]
      const namesPart = match[2] ?? match[3]
      if (!specifier || !namesPart) {
        continue
      }
      for (const part of namesPart.split(',')) {
        const trimmed = part.replace(/#.*$/, '').trim()
        if (!trimmed) {
          continue
        }
        const aliasMatch = /^(\w+)\s+as\s+(\w+)$/.exec(trimmed)
        if (aliasMatch) {
          if (aliasMatch[2] === symbolName) {
            return { specifier, importedName: aliasMatch[1] }
          }
        } else if (trimmed === symbolName) {
          return { specifier, importedName: symbolName }
        }
      }
    }
    return null
  }

  return null
}

function matchEsImportClause(clause: string, symbolName: string): string | null {
  const braceStart = clause.indexOf('{')
  const braceEnd = clause.lastIndexOf('}')
  if (braceStart !== -1 && braceEnd > braceStart) {
    const inside = clause.slice(braceStart + 1, braceEnd)
    for (const rawItem of inside.split(',')) {
      const item = rawItem.replace(/^\s*type\s+/, '').trim()
      if (!item) {
        continue
      }
      const aliasMatch = /^([$\w]+)\s+as\s+([$\w]+)$/.exec(item)
      if (aliasMatch) {
        if (aliasMatch[2] === symbolName) {
          return aliasMatch[1]
        }
      } else if (item === symbolName) {
        return symbolName
      }
    }
  }
  const beforeBrace = (braceStart !== -1 ? clause.slice(0, braceStart) : clause)
    .replace(/,\s*$/, '')
    .trim()
  if (beforeBrace === symbolName) {
    return symbolName
  }
  return null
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

  const baseCandidates = [resolvedBase]
  // TypeScript ESM imports often write `./foo.js` when the source file on disk is `./foo.ts` or `./foo.tsx`.
  if (family === 'ecmascript') {
    const esmSwap = resolvedBase.replace(/\.(mjs|cjs|jsx|js)$/i, '')
    if (esmSwap !== resolvedBase) {
      baseCandidates.push(esmSwap)
    }
  }

  const extensions = EXTENSION_CANDIDATES_BY_FAMILY[family] ?? ['']
  const result: string[] = []
  const seen = new Set<string>()
  for (const base of baseCandidates) {
    for (const suffix of extensions) {
      const candidate = `${base}${suffix}`
      if (!seen.has(candidate)) {
        seen.add(candidate)
        result.push(candidate)
      }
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
