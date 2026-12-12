import type { LocalSymbolImport } from './import-path-resolver'
import { resolveGrammarForFile, type TreeSitterGrammarId } from './language-grammar-registry'
import { MAX_PARSE_BYTES, type SymbolDefinitionSite } from './tree-sitter-runtime'

export type BarrelReexportLink = {
  specifier: string
  exportedName: string
  isDefault: boolean
  isNamespace?: boolean
  isWildcard?: boolean
}

const MAX_REEXPORT_HOPS = 2
const MAX_STAR_REEXPORTS_PER_FILE = 8
const MAX_TOTAL_VISITED_FILES = 16
const NAMED_REEXPORT_PATTERN =
  /^[^\S\r\n]*export\s+(?:type\s+)?\{([^};]{0,2048})\}\s*from\s*['"]([^'"\n]{1,512})['"]/gm
const STAR_AS_REEXPORT_PATTERN =
  /^[^\S\r\n]*export\s+(?:type\s+)?\*\s+as\s+([$\w]+)\s+from\s*['"]([^'"\n]{1,512})['"]/gm
const STAR_REEXPORT_PATTERN = /^[^\S\r\n]*export\s+\*\s+from\s*['"]([^'"\n]{1,512})['"]/gm
const LOCAL_EXPORT_LIST_PATTERN =
  /^[^\S\r\n]*export\s+(?:type\s+)?\{([^};]{0,2048})\}(?!\s*from\b)/gm
const ALIAS_EXPORT_PATTERN = /^([$\w]+)\s+as\s+([$\w]+)$/
// Covers realistic re-exports (body capped at 2048, specifier at 512); a longer one is missed and falls back.
const MAX_REEXPORT_STATEMENT_CHARS = 4096

/** Strips JS/TS `//` and `/* *\/` comments while preserving string literals and newlines. */
function stripCommentsPreservingStrings(text: string): string {
  let out = ''
  let i = 0
  let quote: string | null = null
  while (i < text.length) {
    const ch = text[i]
    const next = text[i + 1]
    if (quote) {
      out += ch
      if (ch === '\\' && i + 1 < text.length) {
        out += next
        i += 2
        continue
      }
      if (ch === quote) {
        quote = null
      }
      i += 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch
      out += ch
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      i += 2
      while (i < text.length && text[i] !== '\n') {
        i += 1
      }
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') {
          out += '\n'
        }
        i += 1
      }
      i += 2
      continue
    }
    out += ch
    i += 1
  }
  return out
}

function isDeclarationExported(
  sourceText: string,
  lineNumber: number,
  symbolName: string
): boolean {
  const clean = stripCommentsPreservingStrings(sourceText)
  const lines = clean.split(/\r?\n/)
  const declLine = lines[lineNumber - 1] ?? ''
  if (/^\s*export\b/.test(declLine)) {
    return true
  }
  const prevLine = lineNumber > 1 ? (lines[lineNumber - 2] ?? '') : ''
  if (/^\s*export\s*(?:declare\s+)?$/.test(prevLine)) {
    return true
  }
  for (const match of clean.matchAll(LOCAL_EXPORT_LIST_PATTERN)) {
    for (const rawItem of match[1].split(',')) {
      const item = rawItem.replace(/^\s*type\s+/, '').trim()
      if (!item) {
        continue
      }
      const alias = ALIAS_EXPORT_PATTERN.exec(item)
      if ((alias ? alias[2] : item) === symbolName) {
        return true
      }
    }
  }
  return false
}

/** Finds the `export { ... } from` binding of `symbolName` in the statement spanning the 1-based cursor, scanning a bounded window. */
export function findNamedReexportAtCursor(
  sourceText: string,
  lineNumber: number,
  column: number,
  symbolName: string
): LocalSymbolImport | null {
  let lineStart = 0
  for (let line = 1; line < lineNumber; line++) {
    lineStart = sourceText.indexOf('\n', lineStart) + 1
    if (lineStart === 0) {
      return null
    }
  }
  const cursor = lineStart + column - 1
  const searchFrom = Math.max(0, cursor - MAX_REEXPORT_STATEMENT_CHARS)
  if (lineStart < searchFrom) {
    return null
  }
  // Statements begin at a line start, so the window opens at the first one in range.
  const windowStart = searchFrom === 0 ? 0 : sourceText.indexOf('\n', searchFrom - 1) + 1
  const scanText = sourceText.slice(windowStart, cursor + MAX_REEXPORT_STATEMENT_CHARS)
  for (const match of scanText.matchAll(NAMED_REEXPORT_PATTERN)) {
    const start = windowStart + match.index
    if (start > cursor) {
      break
    }
    // Monaco reports the word at its right edge too, so the statement end counts as inside.
    if (cursor <= start + match[0].length) {
      const link = findReexportLinksInText(match[0], symbolName)[0]
      return link
        ? {
            specifier: link.specifier,
            importedName: link.exportedName,
            ...(link.isDefault ? { isDefault: true } : {})
          }
        : null
    }
  }
  return null
}

/** Finds explicit `export { ... } from`, `export * as ns from`, and `export * from` links for `symbolName`. */
export function findReexportLinksInText(
  sourceText: string,
  symbolName: string
): BarrelReexportLink[] {
  if (!symbolName) {
    return []
  }
  const cleanText = stripCommentsPreservingStrings(sourceText)
  const links: BarrelReexportLink[] = []
  const seen = new Set<string>()
  const pushUnique = (link: BarrelReexportLink): void => {
    const key = `${link.specifier}\0${link.exportedName}\0${link.isDefault ? 1 : 0}\0${link.isNamespace ? 1 : 0}\0${link.isWildcard ? 1 : 0}`
    if (!seen.has(key)) {
      seen.add(key)
      links.push(link)
    }
  }

  for (const match of cleanText.matchAll(NAMED_REEXPORT_PATTERN)) {
    const body = match[1]
    const specifier = match[2]
    for (const rawItem of body.split(',')) {
      const item = rawItem.replace(/^\s*type\s+/, '').trim()
      if (!item) {
        continue
      }
      const alias = ALIAS_EXPORT_PATTERN.exec(item)
      if (alias) {
        if (alias[2] === symbolName) {
          const isDef = alias[1] === 'default'
          pushUnique({ specifier, exportedName: alias[1], isDefault: isDef })
        }
      } else if (item === symbolName) {
        pushUnique({ specifier, exportedName: item, isDefault: item === 'default' })
      }
    }
  }

  for (const match of cleanText.matchAll(STAR_AS_REEXPORT_PATTERN)) {
    if (match[1] === symbolName) {
      pushUnique({
        specifier: match[2],
        exportedName: symbolName,
        isDefault: false,
        isNamespace: true
      })
    }
  }

  if (symbolName !== 'default') {
    let starCount = 0
    for (const match of cleanText.matchAll(STAR_REEXPORT_PATTERN)) {
      if (starCount >= MAX_STAR_REEXPORTS_PER_FILE) {
        break
      }
      starCount += 1
      pushUnique({
        specifier: match[1],
        exportedName: symbolName,
        isDefault: false,
        isWildcard: true
      })
    }
  }

  return links
}

export type ResolveBarrelReexportParams = {
  startFilePath: string
  startRelativePath: string
  startContent: string
  symbolName: string
  resolveSpecifier: (
    fromRelativePath: string,
    specifier: string
  ) => Promise<{ filePath: string; relativePath: string } | null>
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
  findDefinitions: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
  ) => Promise<SymbolDefinitionSite[]>
  findDefaultExport: (
    grammarId: TreeSitterGrammarId,
    sourceText: string
  ) => Promise<SymbolDefinitionSite[]>
  signal?: AbortSignal
  maxReads?: number
  maxHops?: number
}

/** Follows up to `maxHops` barrel re-exports with global file budget and cycle protection. */
export async function resolveThroughBarrelReexports(
  params: ResolveBarrelReexportParams
): Promise<({ filePath: string; relativePath: string } & SymbolDefinitionSite)[]> {
  const maxReads = params.maxReads ?? MAX_TOTAL_VISITED_FILES
  const maxHops = params.maxHops ?? MAX_REEXPORT_HOPS
  const visitedMaxHops = new Map<string, number>([
    [`${params.startFilePath}\0${params.symbolName}`, maxHops]
  ])
  let totalReads = 0

  const walk = async (
    currentRelativePath: string,
    currentContent: string,
    symbolName: string,
    hopsLeft: number
  ): Promise<({ filePath: string; relativePath: string } & SymbolDefinitionSite)[]> => {
    if (hopsLeft <= 0 || totalReads >= maxReads || params.signal?.aborted) {
      return []
    }
    const links = findReexportLinksInText(currentContent, symbolName)
    for (const link of links) {
      if (totalReads >= maxReads || params.signal?.aborted) {
        return []
      }
      const nextTarget = await params.resolveSpecifier(currentRelativePath, link.specifier)
      if (!nextTarget || params.signal?.aborted) {
        continue
      }
      const nextSymbol = link.isDefault ? 'default' : link.exportedName
      const visitKey = `${nextTarget.filePath}\0${nextSymbol}`
      const nextHops = hopsLeft - 1
      if ((visitedMaxHops.get(visitKey) ?? -1) >= nextHops) {
        continue
      }
      const nextGrammar = resolveGrammarForFile(nextTarget.relativePath)
      if (!nextGrammar || nextGrammar.family !== 'ecmascript') {
        continue
      }
      visitedMaxHops.set(visitKey, nextHops)
      if (link.isNamespace) {
        return [{ ...nextTarget, line: 1, column: 1, endLine: 1, endColumn: 1 }]
      }
      totalReads += 1
      const fileData = await params.readFile(nextTarget.filePath).catch(() => null)
      if (
        !fileData ||
        fileData.isBinary ||
        fileData.content.length > MAX_PARSE_BYTES ||
        params.signal?.aborted
      ) {
        continue
      }
      const rawSites = link.isDefault
        ? await params.findDefaultExport(nextGrammar.id, fileData.content)
        : await params.findDefinitions(nextGrammar.id, fileData.content, link.exportedName)
      const sites = link.isWildcard
        ? rawSites.filter((site) =>
            isDeclarationExported(fileData.content, site.line, link.exportedName)
          )
        : rawSites
      if (sites.length > 0) {
        return sites.map((site) => ({ ...nextTarget, ...site }))
      }
      if (nextHops > 0) {
        const deeper = await walk(nextTarget.relativePath, fileData.content, nextSymbol, nextHops)
        if (deeper.length > 0) {
          return deeper
        }
      }
    }
    return []
  }

  return walk(params.startRelativePath, params.startContent, params.symbolName, maxHops)
}
