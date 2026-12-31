import { isRelativeSpecifier, toModuleStartTarget } from './import-candidate-paths'
import { findLocalSymbolImport } from './import-path-resolver'
import { resolveGrammarForFile, type TreeSitterGrammarId } from './language-grammar-registry'
import { readModuleExports } from './navigation-worker-client'
import { withLineContent } from './parsed-source-lines'
import type { SymbolDefinitionTarget } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES, type SymbolDefinitionSite } from './tree-sitter-runtime'

const MAX_REEXPORT_HOPS = 2
const MAX_TOTAL_VISITED_FILES = 16

type ModuleTarget = { filePath: string; relativePath: string }

type ResolveBarrelReexportParams = {
  startFilePath: string
  startRelativePath: string
  startContent: string
  startGrammar: TreeSitterGrammarId
  symbolName: string
  resolveSpecifier: (fromRelativePath: string, specifier: string) => Promise<ModuleTarget | null>
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
  signal?: AbortSignal
  /** Plain hover follows one relative re-export: one specifier probe and one read, no package or tsconfig metadata. */
  passive?: boolean
}

/**
 * Resolves the start module's export, preferring public exports and following up to
 * `maxHops` re-exports with global file budget and cycle protection.
 */
export async function resolveThroughBarrelReexports(
  params: ResolveBarrelReexportParams
): Promise<SymbolDefinitionTarget[]> {
  const maxHops = params.passive ? 1 : MAX_REEXPORT_HOPS
  const visitedMaxHops = new Map<string, number>([
    [`${params.startFilePath}\0${params.symbolName}`, maxHops]
  ])
  let totalReads = 0

  const walk = async (
    currentTarget: ModuleTarget,
    currentContent: string,
    grammarId: TreeSitterGrammarId,
    symbolName: string,
    hopsLeft: number,
    requireExport: boolean
  ): Promise<SymbolDefinitionTarget[]> => {
    if (params.signal?.aborted) {
      return []
    }
    const {
      links,
      localExport,
      importStatementsText,
      sites,
      exportedSites,
      defaultExportLine = []
    } = await readModuleExports(grammarId, currentContent, symbolName)
    if (params.signal?.aborted) {
      return []
    }
    const toTargets = (found: SymbolDefinitionSite[]): SymbolDefinitionTarget[] =>
      withLineContent(found, currentContent).map((site) => ({ ...currentTarget, ...site }))
    if (exportedSites.length > 0) {
      return toTargets(exportedSites)
    }
    const explicitLinks = links.filter((link) => !link.isWildcard)
    // `import { Order } from './impl'; export { Order }` re-exports the imported binding locally.
    if (explicitLinks.length === 0 && localExport && sites.length === 0) {
      const localImport = findLocalSymbolImport(
        importStatementsText ?? currentContent,
        localExport,
        'ecmascript',
        {
          allowNonRelative: true
        }
      )
      if (localImport) {
        explicitLinks.push({
          specifier: localImport.specifier,
          exportedName: localImport.isDefault ? 'default' : localImport.importedName,
          ...(localImport.isNamespace ? { isNamespace: true } : {})
        })
      }
    }
    let fallback: SymbolDefinitionSite[] = defaultExportLine
    if (explicitLinks.length === 0) {
      if (localExport || (!requireExport && links.length === 0)) {
        return toTargets(sites.length > 0 ? sites : fallback)
      }
      fallback = requireExport ? [] : sites
    }

    const followed = explicitLinks.length > 0 ? explicitLinks : links
    const passiveLinks = followed.slice(0, 1).filter((link) => isRelativeSpecifier(link.specifier))
    for (const link of params.passive ? passiveLinks : followed) {
      if (hopsLeft <= 0 || totalReads >= MAX_TOTAL_VISITED_FILES || params.signal?.aborted) {
        break
      }
      const nextTarget = await params.resolveSpecifier(currentTarget.relativePath, link.specifier)
      if (!nextTarget || params.signal?.aborted) {
        continue
      }
      const visitKey = `${nextTarget.filePath}\0${link.exportedName}`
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
        // A module has no signature, so hover keeps the export line.
        if (params.passive && fallback.length > 0) {
          break
        }
        return [toModuleStartTarget(nextTarget)]
      }
      totalReads += 1
      const fileData = await params.readFile(nextTarget.filePath).catch(() => null)
      if (!fileData || fileData.isBinary || fileData.content.length > MAX_PARSE_BYTES) {
        continue
      }
      const deeper = await walk(
        nextTarget,
        fileData.content,
        nextGrammar.id,
        link.exportedName,
        nextHops,
        link.isWildcard === true
      )
      if (deeper.length > 0) {
        return deeper
      }
    }
    return params.signal?.aborted ? [] : toTargets(fallback)
  }

  return walk(
    { filePath: params.startFilePath, relativePath: params.startRelativePath },
    params.startContent,
    params.startGrammar,
    params.symbolName,
    maxHops,
    false
  )
}
