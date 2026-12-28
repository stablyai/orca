import type { LanguageFamilyId } from './language-grammar-registry'
import {
  buildRelativeImportCandidates,
  isRelativeSpecifier,
  resolveFirstExistingCandidatePaths,
  resolveLiteralThenStrippedPath
} from './import-candidate-paths'
import {
  loadNearestPackageSubpathImports,
  resolvePackageSubpathCandidates
} from './package-subpath-imports-resolver'
import type { PackageSubpathMode } from './package-subpath-targets'
import { extractRequirePathAtColumn } from './require-path-specifier'
import { buildTsconfigAliasCandidates, loadWorktreeTsconfigPaths } from './tsconfig-paths-resolver'
import { stripScriptComments } from '../../../../../shared/text/script-comment-stripping'

export { buildRelativeImportCandidates, joinWorktreePath } from './import-candidate-paths'

export type ImportSpecifierAtCursor = {
  specifier: string
  packageMode?: PackageSubpathMode
  /** 1-based start column of the specifier text inside the line. */
  startColumn: number
  /** 1-based end column (exclusive) of the specifier text inside the line. */
  endColumn: number
}

export type LocalSymbolImport = {
  /** Import specifier, e.g. `./utils`, `../types`, or `@/store/index`. */
  specifier: string
  /** Original exported name to search for in the target file (handles `as` aliases). */
  importedName: string
  /** True when the binding comes from a default import (`import foo from './bar'`). */
  isDefault?: boolean
  /** True when the binding comes from a namespace import (`import * as ns from './bar'`). */
  isNamespace?: boolean
}

const MAX_IMPORT_LINE_SCAN_CHARS = 4096
// Plain hover existence batches stay within this many paths.
export const MAX_PASSIVE_PROBES = 16
const CPP_INCLUDE_LINE = /^\s*#\s*include\s*"([^"\n]+)"/
const PYTHON_RELATIVE_FROM_LINE = /^\s*from\s+(\.+[\w.]*)\s+import\s+/
const ES_NAMED_IMPORT_STATEMENT =
  /^[^\S\r\n]*import\s+(?:type\s+)?((?:[$\w]+\s*,\s*)?(?:\{[^};]{0,2048}\}|\*\s+as\s+[$\w]+)|[$\w]+)\s+from\s+['"]([^'"\n]{1,512})['"]/gm
const PYTHON_FROM_IMPORT_STATEMENT =
  /^[^\S\r\n]*from\s+(\.+[\w.]*)\s+import\s+(?:\(([^)]{0,2048})\)|([^\n#]{1,512}))/gm

/** True when the cursor line itself is an import or `export ... from` statement (not an `export function/const` declaration). */
export function isImportOrExportLine(lineText: string, family: LanguageFamilyId): boolean {
  if (family === 'ecmascript') {
    return (
      /^\s*import\b/.test(lineText) ||
      /^\s*export\s+(?:type\s+)?(?:\*|\{)[^'"\n]*\bfrom\s*['"]/.test(lineText)
    )
  }
  if (family === 'python') {
    return /^\s*(?:from|import)\b/.test(lineText)
  }
  if (family === 'rust') {
    return /^\s*(?:pub(?:\([^)\r\n]{0,64}\))?\s+)?(?:use|mod)\b/.test(lineText)
  }
  if (family === 'php') {
    return /^\s*use\b/.test(lineText)
  }
  if (family === 'java') {
    return /^\s*import\b/.test(lineText)
  }
  return false
}

/** Extracts an import/include path when the 1-based column falls inside it (O(n) bounded, comment-safe). */
export function extractImportSpecifierAtColumn(
  lineText: string,
  column: number,
  family: LanguageFamilyId,
  options: { allowNonRelative?: boolean } = {}
): ImportSpecifierAtCursor | null {
  if (lineText.length > MAX_IMPORT_LINE_SCAN_CHARS) {
    return null
  }
  if (family === 'ecmascript') {
    return extractEsImportSpecifierAtColumn(lineText, column, options.allowNonRelative === true)
  }
  if (family === 'cpp' || family === 'python') {
    const pattern = family === 'cpp' ? CPP_INCLUDE_LINE : PYTHON_RELATIVE_FROM_LINE
    const match = pattern.exec(lineText)
    if (!match?.[1]) {
      return null
    }
    const specifier = match[1]
    const startColumn = match.index + match[0].lastIndexOf(specifier) + 1
    const endColumn = startColumn + specifier.length
    return column >= startColumn && column <= endColumn
      ? { specifier, startColumn, endColumn }
      : null
  }
  if (family === 'ruby' || family === 'php') {
    return extractRequirePathAtColumn(lineText, column, family)
  }
  return null
}

/** Linear single-pass scan skipping `//` and `/*` comments before pairing ES import string quotes. */
function extractEsImportSpecifierAtColumn(
  lineText: string,
  column: number,
  allowNonRelative: boolean
): ImportSpecifierAtCursor | null {
  let i = 0
  while (i < lineText.length) {
    const ch = lineText[i]
    const next = lineText[i + 1]
    if (ch === '/' && next === '/') {
      return null
    }
    if (ch === '/' && next === '*') {
      const endComment = lineText.indexOf('*/', i + 2)
      if (endComment === -1) {
        return null
      }
      i = endComment + 2
      continue
    }
    if (ch !== "'" && ch !== '"') {
      i += 1
      continue
    }
    const openQuoteIdx = i
    let closeQuoteIdx = -1
    for (let j = openQuoteIdx + 1; j < lineText.length; j += 1) {
      if (lineText[j] === '\\') {
        j += 1
        continue
      }
      if (lineText[j] === ch) {
        closeQuoteIdx = j
        break
      }
    }
    if (closeQuoteIdx === -1) {
      return null
    }
    const startColumn = openQuoteIdx + 2
    const endColumn = closeQuoteIdx + 1
    if (column >= startColumn && column <= endColumn) {
      const specifier = lineText.slice(openQuoteIdx + 1, closeQuoteIdx)
      if (!specifier || (!allowNonRelative && !isRelativeSpecifier(specifier))) {
        return null
      }
      const beforeQuote = lineText.slice(0, openQuoteIdx).trimEnd()
      const isRequire = /\brequire\s*\($/.test(beforeQuote)
      const isImportContext =
        isRequire ||
        /\bfrom$/.test(beforeQuote) ||
        /\bimport\s*\($/.test(beforeQuote) ||
        /^\s*import$/.test(beforeQuote)
      return isImportContext
        ? { specifier, startColumn, endColumn, ...(isRequire ? { packageMode: 'require' } : {}) }
        : null
    }
    i = closeQuoteIdx + 1
  }
  return null
}

/** Strips Python strings and `#` comments before unfolding `\` continuations so strings or comments cannot fabricate or truncate Python imports. */
export function normalizePythonImportText(importText: string): string {
  if (
    !importText.includes('#') &&
    !importText.includes('\\') &&
    !importText.includes('"') &&
    !importText.includes("'")
  ) {
    return importText
  }

  let out = ''
  let i = 0
  const len = importText.length
  while (i < len) {
    const ch = importText[i]

    if (ch === '"' || ch === "'") {
      const triple = importText[i + 1] === ch && importText[i + 2] === ch
      out += triple ? '   ' : ' '
      i += triple ? 3 : 1
      while (i < len) {
        const cur = importText[i]
        if (cur === '\\') {
          if (importText[i + 1] === '\r' && importText[i + 2] === '\n') {
            out += ' \r\n'
            i += 3
          } else if (importText[i + 1] === '\n' || importText[i + 1] === '\r') {
            out += ` ${importText[i + 1]}`
            i += 2
          } else {
            out += '  '
            i += 2
          }
          continue
        }
        if (triple) {
          if (cur === ch && importText[i + 1] === ch && importText[i + 2] === ch) {
            out += '   '
            i += 3
            break
          }
          out += cur === '\n' || cur === '\r' ? cur : ' '
          i += 1
        } else {
          if (cur === ch) {
            out += ' '
            i += 1
            break
          }
          if (cur === '\n' || cur === '\r') {
            out += cur
            i += 1
            break
          }
          out += ' '
          i += 1
        }
      }
      continue
    }

    if (ch === '#') {
      i += 1
      while (i < len && importText[i] !== '\n' && importText[i] !== '\r') {
        i += 1
      }
      continue
    }

    if (ch === '\\') {
      if (importText[i + 1] === '\r' && importText[i + 2] === '\n') {
        out += ' '
        i += 3
        continue
      }
      if (importText[i + 1] === '\n') {
        out += ' '
        i += 2
        continue
      }
    }

    out += ch
    i += 1
  }
  return out
}

/** Finds an import in `sourceText` that binds `symbolName` locally (relative or tsconfig alias). */
export function findLocalSymbolImport(
  sourceText: string,
  symbolName: string,
  family: LanguageFamilyId,
  options: { allowNonRelative?: boolean } = {}
): LocalSymbolImport | null {
  if (!symbolName || !sourceText.includes(symbolName)) {
    return null
  }
  if (family === 'ecmascript') {
    const code = stripScriptComments(sourceText, false)
    for (const match of code.matchAll(ES_NAMED_IMPORT_STATEMENT)) {
      const clause = match[1]?.trim()
      const specifier = match[2]
      if (!clause || !specifier) {
        continue
      }
      if (!options.allowNonRelative && !isRelativeSpecifier(specifier)) {
        continue
      }
      const resolved = matchEsImportClause(clause, symbolName)
      if (resolved) {
        return { specifier, ...resolved }
      }
    }
    return null
  }
  if (family === 'python') {
    const code = normalizePythonImportText(sourceText)
    for (const match of code.matchAll(PYTHON_FROM_IMPORT_STATEMENT)) {
      const specifier = match[1]
      const rawNames = match[2] ?? match[3]
      if (!specifier || !rawNames) {
        continue
      }
      for (const part of rawNames.split(',')) {
        const trimmed = part.trim()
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

function matchEsImportClause(
  clause: string,
  symbolName: string
): Omit<LocalSymbolImport, 'specifier'> | null {
  const namespaceMatch = /(?:^|,)\s*\*\s+as\s+([$\w]+)\s*$/.exec(clause)
  if (namespaceMatch?.[1] === symbolName) {
    return { importedName: symbolName, isNamespace: true }
  }
  const bindings = namespaceMatch ? clause.slice(0, namespaceMatch.index) : clause
  const braceStart = bindings.indexOf('{')
  const braceEnd = bindings.lastIndexOf('}')
  if (braceStart !== -1 && braceEnd > braceStart) {
    const inside = bindings.slice(braceStart + 1, braceEnd)
    for (const rawItem of inside.split(',')) {
      const item = rawItem.replace(/^\s*type\s+/, '').trim()
      if (!item) {
        continue
      }
      const aliasMatch = /^([$\w]+)\s+as\s+([$\w]+)$/.exec(item)
      if (aliasMatch) {
        if (aliasMatch[2] === symbolName) {
          return { importedName: aliasMatch[1] }
        }
      } else if (item === symbolName) {
        return { importedName: symbolName }
      }
    }
  }
  const beforeBrace = (braceStart !== -1 ? bindings.slice(0, braceStart) : bindings)
    .replace(/,\s*$/, '')
    .trim()
  return beforeBrace === symbolName ? { importedName: symbolName, isDefault: true } : null
}

/** Resolves a relative or tsconfig-aliased import specifier to an existing file in the worktree. */
export async function resolveImportTargetPath(
  worktreePath: string,
  currentRelativePath: string,
  specifier: string,
  family: LanguageFamilyId,
  pathsExist: (filePaths: string[]) => Promise<boolean[]>,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  signal?: AbortSignal,
  cacheScopeKey = 'local',
  packageMode: PackageSubpathMode = 'import',
  passive = false
): Promise<{ filePath: string; relativePath: string } | null> {
  const findExisting = (relCandidates: string[]) => {
    // Plain hover skips extensionless candidates, whose directory check costs an extra read.
    const candidates = passive
      ? relCandidates
          .filter((rel) => rel.slice(rel.lastIndexOf('/') + 1).includes('.'))
          .slice(0, MAX_PASSIVE_PROBES)
      : relCandidates
    return resolveFirstExistingCandidatePaths(worktreePath, candidates, pathsExist, readFile)
  }
  const findTsconfigAliasTarget = async (targetPath: string) => {
    const config = await loadWorktreeTsconfigPaths(worktreePath, readFile, cacheScopeKey)
    return signal?.aborted ? null : findExisting(buildTsconfigAliasCandidates(targetPath, config))
  }
  const resolvePath = async (targetPath: string) => {
    let relCandidates: string[] = []
    if (family === 'python' ? targetPath.startsWith('.') : isRelativeSpecifier(targetPath)) {
      relCandidates = buildRelativeImportCandidates(currentRelativePath, targetPath, family)
    } else if (family === 'ecmascript') {
      // TypeScript tries `paths` before package imports, whose `#/` target may be unbuilt or null.
      const isSlashSubpath = targetPath.startsWith('#/')
      if (isSlashSubpath) {
        const aliasTarget = await findTsconfigAliasTarget(targetPath)
        if (aliasTarget || signal?.aborted) {
          return aliasTarget
        }
      }
      if (targetPath.startsWith('#')) {
        const pkgConfig = await loadNearestPackageSubpathImports(
          worktreePath,
          currentRelativePath,
          pathsExist,
          readFile,
          cacheScopeKey,
          packageMode
        )
        if (signal?.aborted) {
          return null
        }
        const pkgMatch = pkgConfig && resolvePackageSubpathCandidates(targetPath, pkgConfig)
        if (pkgMatch?.matched) {
          relCandidates = pkgMatch.candidates
          if (relCandidates.length === 0) {
            return null
          }
        }
      }
      if (relCandidates.length === 0 && !isSlashSubpath) {
        return findTsconfigAliasTarget(targetPath)
      }
    }
    return signal?.aborted ? null : findExisting(relCandidates)
  }
  return resolveLiteralThenStrippedPath(specifier, family, packageMode, resolvePath, signal)
}
