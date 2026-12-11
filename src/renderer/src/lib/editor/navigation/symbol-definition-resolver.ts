import type {
  SearchOptions,
  SearchResult
} from '../../../../../shared/file-search/code-search-types'
import {
  createTimedLruCache,
  mapWithBoundedConcurrency,
  scoreCandidateFile
} from './definition-candidate-ranking'
import { resolveFirstExistingRelativeImport } from './import-candidate-paths'
import {
  extractImportSpecifierAtColumn,
  findLocalSymbolImport,
  isImportOrExportLine
} from './import-path-resolver'
import {
  getFamilyIncludePattern,
  resolveGrammarForFile,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import {
  findDefaultExportInText,
  findDefinitionsInText,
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
  findDefinitions?: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
  ) => Promise<SymbolDefinitionSite[]>
  findDefaultExport?: (
    grammarId: TreeSitterGrammarId,
    sourceText: string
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
  /** Unique per-model instance id so original/modified diff panes never share a cache slot. */
  modelInstanceId?: number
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
  const findDefault = host.findDefaultExport ?? findDefaultExportInText

  // 1. Direct click on a relative import/include specifier string.
  const importAtCursor = extractImportSpecifierAtColumn(
    request.lineText,
    request.column,
    grammar.family
  )
  if (importAtCursor) {
    const resolvedImport = await resolveFirstExistingRelativeImport(
      request.worktreePath,
      request.relativePath,
      importAtCursor.specifier,
      grammar.family,
      host.pathsExist,
      host.readFile
    )
    if (request.signal?.aborted) {
      return []
    }
    if (resolvedImport) {
      const results: SymbolDefinitionTarget[] = [
        { ...resolvedImport, line: 1, column: 1, endLine: 1, endColumn: 1 }
      ]
      resolutionCache.set(cacheKey, results)
      return results
    }
  }

  if (!request.symbolName || request.signal?.aborted) {
    return []
  }

  const lookupSameFile = async (): Promise<SymbolDefinitionTarget[]> => {
    const sites = await findDefs(grammar.id, request.sourceText, request.symbolName)
    return sites
      .filter((site) => !isCursorInsideSite(request.lineNumber, request.column, site))
      .map((site) => ({ filePath: request.filePath, relativePath: request.relativePath, ...site }))
  }

  // 2/3. Prefer same-file definitions over local imports so shadowing local bindings win,
  // unless the cursor itself sits on the import/export-from statement.
  const cursorOnImportLine = isImportOrExportLine(request.lineText, grammar.family)
  if (!cursorOnImportLine) {
    const sameFileResults = await lookupSameFile()
    if (request.signal?.aborted) {
      return []
    }
    if (sameFileResults.length > 0) {
      resolutionCache.set(cacheKey, sameFileResults)
      return sameFileResults
    }
  }

  const localImport = findLocalSymbolImport(request.sourceText, request.symbolName, grammar.family)
  if (localImport) {
    const resolvedImport = await resolveFirstExistingRelativeImport(
      request.worktreePath,
      request.relativePath,
      localImport.specifier,
      grammar.family,
      host.pathsExist,
      host.readFile
    )
    if (request.signal?.aborted) {
      return []
    }
    const targetGrammar = resolvedImport ? resolveGrammarForFile(resolvedImport.relativePath) : null
    if (resolvedImport && targetGrammar) {
      const fileData = await host.readFile(resolvedImport.filePath).catch(() => null)
      if (request.signal?.aborted) {
        return []
      }
      if (fileData && !fileData.isBinary && fileData.content.length <= MAX_FILE_BYTES) {
        const sites = localImport.isDefault
          ? await findDefault(targetGrammar.id, fileData.content)
          : await findDefs(targetGrammar.id, fileData.content, localImport.importedName)
        if (request.signal?.aborted) {
          return []
        }
        if (sites.length > 0) {
          const results = sites.map((site) => ({ ...resolvedImport, ...site }))
          resolutionCache.set(cacheKey, results)
          return results
        }
      }
    }
  }

  if (cursorOnImportLine) {
    const sameFileResults = await lookupSameFile()
    if (request.signal?.aborted) {
      return []
    }
    if (sameFileResults.length > 0) {
      resolutionCache.set(cacheKey, sameFileResults)
      return sameFileResults
    }
  }

  // 4. Cross-file grep-then-parse via ripgrep + tree-sitter.
  const normalizedCurrentRel = normalizeRelPath(request.relativePath)
  const includePattern = getFamilyIncludePattern(grammar.family)
  const searchResult = await host
    .searchFiles(
      {
        query: request.symbolName,
        rootPath: request.worktreePath,
        caseSensitive: true,
        wholeWord: true,
        includePattern: includePattern || undefined,
        excludePattern: normalizedCurrentRel || undefined,
        maxResults: MAX_RIPGREP_RESULTS
      },
      request.signal
    )
    .catch(() => null)

  if (!searchResult || searchResult.files.length === 0 || request.signal?.aborted) {
    return []
  }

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
        fileData.content.length > MAX_FILE_BYTES ||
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

function normalizeRelPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '')
}

function buildCacheKey(request: ResolveDefinitionRequest): string {
  const modelId = request.modelInstanceId ?? 0
  const version = request.contentVersion ?? request.sourceText.length
  return `${request.worktreePath}\0${modelId}\0${request.filePath}\0${version}\0${request.lineNumber}:${request.column}\0${request.symbolName}`
}
