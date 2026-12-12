import type {
  SearchOptions,
  SearchResult
} from '../../../../../shared/file-search/code-search-types'
import {
  buildRipgrepExcludePattern,
  createTimedLruCache,
  mapWithBoundedConcurrency,
  selectRankedCrossFileCandidates
} from './definition-candidate-ranking'
import { resolveDirectImportDefinitions } from './direct-import-definition-resolver'
import {
  extractImportSpecifierAtColumn,
  isImportOrExportLine,
  resolveImportTargetPath
} from './import-path-resolver'
import {
  getFamilyIncludePattern,
  resolveGrammarForFile,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import {
  findDefaultExportInText,
  findDefinitionsInText,
  MAX_PARSE_BYTES,
  type SymbolDefinitionSite
} from './tree-sitter-runtime'

export type SymbolDefinitionTarget = {
  filePath: string
  relativePath: string
  /** 1-based line number. */
  line: number
  /** 1-based start column. */
  column: number
  /** 1-based end line number. */
  endLine: number
  /** 1-based end column. */
  endColumn: number
}

export type DefinitionSearchHost = {
  searchFiles: (options: SearchOptions, signal?: AbortSignal) => Promise<SearchResult>
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
  pathsExist: (filePaths: string[]) => Promise<boolean[]>
  listDir?: (dirPath: string) => Promise<readonly { name: string; isDirectory: boolean }[]>
  findDefinitions?: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string,
    cursor?: { lineNumber: number; column: number }
  ) => Promise<SymbolDefinitionSite[]>
  findDefaultExport?: (
    grammarId: TreeSitterGrammarId,
    sourceText: string
  ) => Promise<SymbolDefinitionSite[]>
}

export type ResolveDefinitionRequest = {
  worktreePath: string
  worktreeId?: string
  runtimeEnvironmentId?: string | null
  filePath: string
  relativePath: string
  languageId: string
  sourceText: string
  lineText: string
  /** 1-based cursor line. */
  lineNumber: number
  /** 1-based cursor column. */
  column: number
  symbolName: string
  /** Unique per-model instance id so original/modified diff panes never share a cache slot. */
  modelInstanceId?: number
  /** Optional editor buffer version so same-length edits invalidate the short-lived cache. */
  contentVersion?: number
  /** When true (passive hover), skip repo-wide ripgrep search and resolve only same-file + direct imports. */
  disableWorkspaceSearch?: boolean
  /** When true (hover), return empty immediately if cursor is already on the symbol's own declaration. */
  stopIfCursorOnOwnDefinition?: boolean
  signal?: AbortSignal
}

const MAX_RIPGREP_RESULTS = 200
const MAX_CANDIDATE_FILES = 24
const READ_CONCURRENCY = 6
const CACHE_MAX_ENTRIES = 64
const CACHE_TTL_MS = 5_000

const resolutionCache = createTimedLruCache<SymbolDefinitionTarget[]>(
  CACHE_MAX_ENTRIES,
  CACHE_TTL_MS
)

export function clearDefinitionResolutionCache(): void {
  resolutionCache.clear()
}

export async function resolveSymbolDefinitions(
  request: ResolveDefinitionRequest,
  host: DefinitionSearchHost
): Promise<SymbolDefinitionTarget[]> {
  if (request.signal?.aborted) {
    return []
  }

  const grammar = resolveGrammarForFile(
    request.relativePath || request.filePath,
    request.languageId
  )
  if (!grammar) {
    return []
  }

  const cursorOnImportLine = isImportOrExportLine(request.lineText, grammar.family)
  const cacheKey = buildCacheKey(request)
  const cached = resolutionCache.get(cacheKey)
  if (cached) {
    return cached
  }

  const findDefs = host.findDefinitions ?? findDefinitionsInText
  const findDefault = host.findDefaultExport ?? findDefaultExportInText
  const allowAliasImports = grammar.family === 'ecmascript'
  const cacheScopeKey = `${request.runtimeEnvironmentId ?? 'local'}\0${request.worktreeId ?? ''}`
  const hasWorktree = Boolean(request.worktreePath)

  // 1. Direct click on a relative or tsconfig-alias import/include specifier string.
  const importAtCursor = hasWorktree
    ? extractImportSpecifierAtColumn(request.lineText, request.column, grammar.family, {
        allowNonRelative: allowAliasImports
      })
    : null
  if (importAtCursor) {
    const resolvedImport = await resolveImportTargetPath(
      request.worktreePath,
      request.relativePath,
      importAtCursor.specifier,
      grammar.family,
      host.pathsExist,
      host.readFile,
      request.signal,
      cacheScopeKey
    )
    if (request.signal?.aborted) {
      return []
    }
    if (resolvedImport) {
      const results = [{ ...resolvedImport, line: 1, column: 1, endLine: 1, endColumn: 1 }]
      resolutionCache.set(cacheKey, results)
      return results
    }
  }

  if (!request.symbolName || request.signal?.aborted) {
    return []
  }

  const lookupSameFile = async (): Promise<{
    targets: SymbolDefinitionTarget[]
    ownDeclTargets: SymbolDefinitionTarget[]
  }> => {
    const sites = await findDefs(grammar.id, request.sourceText, request.symbolName, request)
    const targets: SymbolDefinitionTarget[] = []
    const ownDeclTargets: SymbolDefinitionTarget[] = []
    for (const site of sites) {
      const target = { filePath: request.filePath, relativePath: request.relativePath, ...site }
      if (isCursorInsideSite(request.lineNumber, request.column, site)) {
        ownDeclTargets.push(target)
      } else {
        targets.push(target)
      }
    }
    return { targets, ownDeclTargets }
  }

  // 2. Prefer same-file definitions over imports so shadowing local bindings win.
  // When cursor is on the symbol's own sole declaration (`F12` / `Cmd+Click`), return it so Monaco auto-opens Show Usages / Peek References.
  if (!cursorOnImportLine) {
    const sameFile = await lookupSameFile()
    if (request.signal?.aborted) {
      return []
    }
    if (request.stopIfCursorOnOwnDefinition && sameFile.ownDeclTargets.length > 0) {
      resolutionCache.set(cacheKey, [])
      return []
    }
    if (sameFile.targets.length > 0) {
      resolutionCache.set(cacheKey, sameFile.targets)
      return sameFile.targets
    }
    if (sameFile.ownDeclTargets.length > 0) {
      const ownResult = [sameFile.ownDeclTargets[0]]
      resolutionCache.set(cacheKey, ownResult)
      return ownResult
    }
  }

  // 3. Direct imports, barrel re-exports, Rust/PHP modules, and Go package siblings (no ripgrep).
  if (hasWorktree) {
    const directHits = await resolveDirectImportDefinitions({
      worktreePath: request.worktreePath,
      relativePath: request.relativePath,
      sourceText: request.sourceText,
      symbolName: request.symbolName,
      family: grammar.family,
      grammarId: grammar.id,
      cacheScopeKey,
      signal: request.signal,
      host,
      findDefs,
      findDefault
    })
    if (request.signal?.aborted) {
      return []
    }
    if (directHits.length > 0) {
      resolutionCache.set(cacheKey, directHits)
      return directHits
    }
  }

  if (cursorOnImportLine) {
    const sameFile = await lookupSameFile()
    if (request.signal?.aborted) {
      return []
    }
    if (request.stopIfCursorOnOwnDefinition && sameFile.ownDeclTargets.length > 0) {
      resolutionCache.set(cacheKey, [])
      return []
    }
    if (sameFile.targets.length > 0) {
      resolutionCache.set(cacheKey, sameFile.targets)
      return sameFile.targets
    }
    if (sameFile.ownDeclTargets.length > 0) {
      const ownResult = [sameFile.ownDeclTargets[0]]
      resolutionCache.set(cacheKey, ownResult)
      return ownResult
    }
  }

  if (!hasWorktree || request.disableWorkspaceSearch) {
    resolutionCache.set(cacheKey, [])
    return []
  }

  // 4. Cross-file grep-then-parse via ripgrep + tree-sitter.
  const normalizedCurrentRel = request.relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const includePattern = getFamilyIncludePattern(grammar.family)
  const searchResult = await host
    .searchFiles(
      {
        query: request.symbolName,
        rootPath: request.worktreePath,
        caseSensitive: true,
        wholeWord: true,
        includePattern: includePattern || undefined,
        excludePattern: buildRipgrepExcludePattern(normalizedCurrentRel),
        maxResults: MAX_RIPGREP_RESULTS,
        searchLane: 'navigation'
      },
      request.signal
    )
    .catch(() => null)

  if (!searchResult || searchResult.files.length === 0 || request.signal?.aborted) {
    return []
  }

  const candidates = selectRankedCrossFileCandidates(
    searchResult.files,
    request.filePath,
    request.relativePath,
    request.worktreePath,
    grammar.family,
    request.symbolName,
    MAX_CANDIDATE_FILES
  )
  if (candidates.length === 0) {
    return []
  }

  let hadReadFailure = false
  const perCandidateResults = await mapWithBoundedConcurrency(
    candidates,
    READ_CONCURRENCY,
    async (candidate): Promise<SymbolDefinitionTarget[]> => {
      if (request.signal?.aborted) {
        return []
      }
      const fileData = await host.readFile(candidate.filePath).catch(() => {
        hadReadFailure = true
        return null
      })
      if (
        !fileData ||
        fileData.isBinary ||
        fileData.content.length > MAX_PARSE_BYTES ||
        request.signal?.aborted
      ) {
        return []
      }
      const sites = await findDefs(candidate.grammar.id, fileData.content, request.symbolName)
      return sites.map((site) => ({
        filePath: candidate.filePath,
        relativePath: candidate.relativePath,
        ...site
      }))
    }
  )

  if (request.signal?.aborted) {
    return []
  }
  const results = perCandidateResults.flat()
  if (results.length > 0 || !hadReadFailure) {
    resolutionCache.set(cacheKey, results)
  }
  return results
}

function isCursorInsideSite(line: number, column: number, site: SymbolDefinitionSite): boolean {
  return !(
    line < site.line ||
    line > site.endLine ||
    (line === site.line && column < site.column) ||
    (line === site.endLine && column > site.endColumn)
  )
}

function buildCacheKey(request: ResolveDefinitionRequest): string {
  const mode = `${request.disableWorkspaceSearch ? 1 : 0}${request.stopIfCursorOnOwnDefinition ? 1 : 0}`
  return `${request.runtimeEnvironmentId ?? 'local'}\0${request.worktreeId ?? ''}\0${request.worktreePath}\0${request.modelInstanceId ?? 0}\0${request.filePath}\0${request.contentVersion ?? request.sourceText.length}\0${mode}\0${request.lineNumber}:${request.column}\0${request.symbolName}`
}
