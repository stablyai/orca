import type {
  SearchOptions,
  SearchResult
} from '../../../../../shared/file-search/code-search-types'
import {
  createTimedLruCache,
  mapWithBoundedConcurrency,
  scoreCandidateFile
} from './definition-candidate-ranking'
import {
  buildRelativeImportCandidates,
  extractImportSpecifierAtColumn,
  findLocalSymbolImport,
  joinWorktreePath
} from './import-path-resolver'
import {
  resolveGrammarForFile,
  type GrammarSpec,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import { findDefinitionsInText, type SymbolDefinitionSite } from './tree-sitter-runtime'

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
  findDefinitions?: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
  ) => Promise<SymbolDefinitionSite[]>
}

export type ResolveDefinitionRequest = {
  worktreePath: string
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
  /** Optional editor buffer version so same-length edits invalidate the short-lived cache. */
  contentVersion?: number
  signal?: AbortSignal
}

const MAX_RIPGREP_RESULTS = 200
const MAX_CANDIDATE_FILES = 24
const READ_CONCURRENCY = 6
const MAX_FILE_BYTES = 512 * 1024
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

  const cacheKey = buildCacheKey(request)
  const cached = resolutionCache.get(cacheKey)
  if (cached) {
    return cached
  }

  const findDefs = host.findDefinitions ?? findDefinitionsInText

  // 1. Direct click on a relative import/include specifier string.
  const importAtCursor = extractImportSpecifierAtColumn(
    request.lineText,
    request.column,
    grammar.family
  )
  if (importAtCursor) {
    const resolvedImport = await resolveFirstExistingImport(
      request.worktreePath,
      request.relativePath,
      importAtCursor.specifier,
      grammar,
      host
    )
    if (resolvedImport) {
      const results: SymbolDefinitionTarget[] = [
        {
          filePath: resolvedImport.filePath,
          relativePath: resolvedImport.relativePath,
          line: 1,
          column: 1,
          endLine: 1,
          endColumn: 1
        }
      ]
      resolutionCache.set(cacheKey, results)
      return results
    }
  }

  if (!request.symbolName || request.signal?.aborted) {
    return []
  }

  // 2. Explicit local relative import for this exact symbol (handles `as` aliases and avoids workspace scan).
  const localImport = findLocalSymbolImport(request.sourceText, request.symbolName, grammar.family)
  if (localImport) {
    const resolvedImport = await resolveFirstExistingImport(
      request.worktreePath,
      request.relativePath,
      localImport.specifier,
      grammar,
      host
    )
    if (resolvedImport && !request.signal?.aborted) {
      const targetGrammar = resolveGrammarForFile(resolvedImport.relativePath)
      if (targetGrammar) {
        const fileData = await host.readFile(resolvedImport.filePath).catch(() => null)
        if (
          fileData &&
          !fileData.isBinary &&
          fileData.content.length <= MAX_FILE_BYTES &&
          !request.signal?.aborted
        ) {
          const sites = await findDefs(targetGrammar.id, fileData.content, localImport.importedName)
          if (sites.length > 0) {
            const results = sites.map((site) =>
              toTarget(resolvedImport.filePath, resolvedImport.relativePath, site)
            )
            resolutionCache.set(cacheKey, results)
            return results
          }
        }
      }
    }
  }

  // 3. Same-file definitions (instant, no disk I/O).
  const sameFileSites = await findDefs(grammar.id, request.sourceText, request.symbolName)
  const nonSelfSameFile = sameFileSites.filter(
    (site) => !isCursorInsideSite(request.lineNumber, request.column, site)
  )
  if (nonSelfSameFile.length > 0) {
    const results = nonSelfSameFile.map((site) =>
      toTarget(request.filePath, request.relativePath, site)
    )
    resolutionCache.set(cacheKey, results)
    return results
  }

  if (request.signal?.aborted) {
    return []
  }

  // 4. Cross-file grep-then-parse via ripgrep + tree-sitter.
  const searchResult = await host
    .searchFiles(
      {
        query: request.symbolName,
        rootPath: request.worktreePath,
        caseSensitive: true,
        wholeWord: true,
        maxResults: MAX_RIPGREP_RESULTS
      },
      request.signal
    )
    .catch(() => null)

  if (!searchResult || searchResult.files.length === 0 || request.signal?.aborted) {
    return []
  }

  const normalizedCurrentRel = normalizeRelPath(request.relativePath)
  const candidates = searchResult.files
    .map((file) => {
      const normalizedRel = normalizeRelPath(file.relativePath)
      if (normalizedRel === normalizedCurrentRel) {
        return null
      }
      const candidateGrammar = resolveGrammarForFile(normalizedRel)
      if (!candidateGrammar || candidateGrammar.family !== grammar.family) {
        return null
      }
      return {
        filePath: file.filePath,
        relativePath: normalizedRel,
        grammar: candidateGrammar,
        score: scoreCandidateFile(normalizedRel, normalizedCurrentRel, request.symbolName)
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATE_FILES)

  if (candidates.length === 0) {
    return []
  }

  const perCandidateResults = await mapWithBoundedConcurrency(
    candidates,
    READ_CONCURRENCY,
    async (candidate): Promise<SymbolDefinitionTarget[]> => {
      if (request.signal?.aborted) {
        return []
      }
      const fileData = await host.readFile(candidate.filePath).catch(() => null)
      if (
        !fileData ||
        fileData.isBinary ||
        fileData.content.length > MAX_FILE_BYTES ||
        request.signal?.aborted
      ) {
        return []
      }
      const sites = await findDefs(candidate.grammar.id, fileData.content, request.symbolName)
      return sites.map((site) => toTarget(candidate.filePath, candidate.relativePath, site))
    }
  )

  const results = perCandidateResults.flat()
  if (!request.signal?.aborted) {
    resolutionCache.set(cacheKey, results)
  }
  return results
}

async function resolveFirstExistingImport(
  worktreePath: string,
  currentRelativePath: string,
  specifier: string,
  grammar: GrammarSpec,
  host: DefinitionSearchHost
): Promise<{ filePath: string; relativePath: string } | null> {
  const relCandidates = buildRelativeImportCandidates(
    currentRelativePath,
    specifier,
    grammar.family
  )
  if (relCandidates.length === 0) {
    return null
  }
  const absCandidates = relCandidates.map((rel) => joinWorktreePath(worktreePath, rel))
  const existsFlags = await host.pathsExist(absCandidates).catch(() => [])
  const matchIndex = existsFlags.findIndex(Boolean)
  if (matchIndex === -1) {
    return null
  }
  return {
    filePath: absCandidates[matchIndex],
    relativePath: relCandidates[matchIndex]
  }
}

function isCursorInsideSite(line: number, column: number, site: SymbolDefinitionSite): boolean {
  if (line < site.line || line > site.endLine) {
    return false
  }
  if (line === site.line && column < site.column) {
    return false
  }
  if (line === site.endLine && column > site.endColumn) {
    return false
  }
  return true
}

function toTarget(
  filePath: string,
  relativePath: string,
  site: SymbolDefinitionSite
): SymbolDefinitionTarget {
  return {
    filePath,
    relativePath,
    line: site.line,
    column: site.column,
    endLine: site.endLine,
    endColumn: site.endColumn
  }
}

function normalizeRelPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '')
}

function buildCacheKey(request: ResolveDefinitionRequest): string {
  const version = request.contentVersion ?? request.sourceText.length
  return `${request.worktreePath}\0${request.filePath}\0${version}\0${request.lineNumber}:${request.column}\0${request.symbolName}`
}
