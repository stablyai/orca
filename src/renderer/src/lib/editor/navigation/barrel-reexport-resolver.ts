import { resolveGrammarForFile, type TreeSitterGrammarId } from './language-grammar-registry'
import { MAX_PARSE_BYTES, type SymbolDefinitionSite } from './tree-sitter-runtime'

export type BarrelReexportLink = {
  specifier: string
  exportedName: string
  isDefault: boolean
  isNamespace?: boolean
}

const MAX_REEXPORT_HOPS = 2
const MAX_STAR_REEXPORTS_PER_FILE = 8
const MAX_TOTAL_VISITED_FILES = 16
const NAMED_REEXPORT_PATTERN =
  /^[^\S\r\n]*export\s+(?:type\s+)?\{([^};]{0,2048})\}\s*from\s*['"]([^'"\n]{1,512})['"]/gm
const STAR_AS_REEXPORT_PATTERN =
  /^[^\S\r\n]*export\s+(?:type\s+)?\*\s+as\s+([$\w]+)\s+from\s*['"]([^'"\n]{1,512})['"]/gm
const STAR_REEXPORT_PATTERN = /^[^\S\r\n]*export\s+\*\s+from\s*['"]([^'"\n]{1,512})['"]/gm
const ALIAS_EXPORT_PATTERN = /^([$\w]+)\s+as\s+([$\w]+)$/

function stripInlineComments(text: string): string {
  return text.replace(/\/\*[\s\S]{0,2048}?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

/** Finds explicit `export { ... } from`, `export * as ns from`, and `export * from` links for `symbolName`. */
export function findReexportLinksInText(
  sourceText: string,
  symbolName: string
): BarrelReexportLink[] {
  if (!symbolName) {
    return []
  }
  const links: BarrelReexportLink[] = []
  const seen = new Set<string>()
  const pushUnique = (link: BarrelReexportLink): void => {
    const key = `${link.specifier}\0${link.exportedName}\0${link.isDefault ? 1 : 0}\0${link.isNamespace ? 1 : 0}`
    if (!seen.has(key)) {
      seen.add(key)
      links.push(link)
    }
  }

  for (const match of sourceText.matchAll(NAMED_REEXPORT_PATTERN)) {
    const body = stripInlineComments(match[1])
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

  if (symbolName !== 'default') {
    for (const match of sourceText.matchAll(STAR_AS_REEXPORT_PATTERN)) {
      if (match[1] === symbolName) {
        pushUnique({
          specifier: match[2],
          exportedName: symbolName,
          isDefault: false,
          isNamespace: true
        })
      }
    }
    let starCount = 0
    for (const match of sourceText.matchAll(STAR_REEXPORT_PATTERN)) {
      if (starCount >= MAX_STAR_REEXPORTS_PER_FILE) {
        break
      }
      starCount += 1
      pushUnique({ specifier: match[1], exportedName: symbolName, isDefault: false })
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
  maxHops?: number
}

/** Follows up to `maxHops` barrel re-exports with global file budget and cycle protection. */
export async function resolveThroughBarrelReexports(
  params: ResolveBarrelReexportParams
): Promise<({ filePath: string; relativePath: string } & SymbolDefinitionSite)[]> {
  const maxHops = params.maxHops ?? MAX_REEXPORT_HOPS
  const visited = new Set<string>([`${params.startFilePath}\0${params.symbolName}`])
  let totalReads = 0

  const walk = async (
    currentRelativePath: string,
    currentContent: string,
    symbolName: string,
    hopsLeft: number
  ): Promise<({ filePath: string; relativePath: string } & SymbolDefinitionSite)[]> => {
    if (hopsLeft <= 0 || totalReads >= MAX_TOTAL_VISITED_FILES || params.signal?.aborted) {
      return []
    }
    const links = findReexportLinksInText(currentContent, symbolName)
    for (const link of links) {
      if (totalReads >= MAX_TOTAL_VISITED_FILES || params.signal?.aborted) {
        return []
      }
      const nextTarget = await params.resolveSpecifier(currentRelativePath, link.specifier)
      if (!nextTarget || params.signal?.aborted) {
        continue
      }
      const nextSymbol = link.isDefault ? 'default' : link.exportedName
      const visitKey = `${nextTarget.filePath}\0${nextSymbol}`
      if (visited.has(visitKey)) {
        continue
      }
      const nextGrammar = resolveGrammarForFile(nextTarget.relativePath)
      if (!nextGrammar || nextGrammar.family !== 'ecmascript') {
        continue
      }
      visited.add(visitKey)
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
      const sites = link.isDefault
        ? await params.findDefaultExport(nextGrammar.id, fileData.content)
        : await params.findDefinitions(nextGrammar.id, fileData.content, link.exportedName)
      if (sites.length > 0) {
        return sites.map((site) => ({ ...nextTarget, ...site }))
      }
      if (hopsLeft > 1) {
        const deeper = await walk(
          nextTarget.relativePath,
          fileData.content,
          nextSymbol,
          hopsLeft - 1
        )
        if (deeper.length > 0) {
          return deeper
        }
      }
    }
    return []
  }

  return walk(params.startRelativePath, params.startContent, params.symbolName, maxHops)
}
