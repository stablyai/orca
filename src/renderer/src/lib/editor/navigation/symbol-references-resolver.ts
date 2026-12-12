import type {
  SearchOptions,
  SearchResult
} from '../../../../../shared/file-search/code-search-types'
import {
  buildRipgrepExcludePattern,
  mapWithBoundedConcurrency,
  selectRankedCrossFileCandidates
} from './definition-candidate-ranking'
import {
  getFamilyIncludePattern,
  resolveGrammarForFile,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import { findIdentifierOccurrencesInText } from './tree-sitter-document-queries'
import {
  findDefinitionsInText,
  MAX_PARSE_BYTES,
  type SymbolDefinitionSite
} from './tree-sitter-runtime'

export type SymbolReferenceTarget = {
  filePath: string
  relativePath: string
  line: number
  column: number
  endLine: number
  endColumn: number
}

export type ReferenceSearchHost = {
  searchFiles: (options: SearchOptions, signal?: AbortSignal) => Promise<SearchResult>
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
  findOccurrences?: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
  ) => Promise<SymbolDefinitionSite[]>
  findDefinitions?: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
  ) => Promise<SymbolDefinitionSite[]>
}

export type ResolveReferencesRequest = {
  worktreePath: string
  filePath: string
  relativePath: string
  languageId: string
  sourceText: string
  symbolName: string
  includeDeclaration?: boolean
  signal?: AbortSignal
}

const MAX_RIPGREP_REFERENCE_RESULTS = 300
export const MAX_REFERENCE_FILES = 30
const MAX_TOTAL_REFERENCES = 500
const READ_CONCURRENCY = 6

/** Resolves syntax-verified cross-file references (excluding comments, strings, and keywords). */
export async function resolveSymbolReferences(
  request: ResolveReferencesRequest,
  host: ReferenceSearchHost
): Promise<SymbolReferenceTarget[]> {
  if (!request.symbolName || request.signal?.aborted) {
    return []
  }

  const grammar = resolveGrammarForFile(
    request.relativePath || request.filePath,
    request.languageId
  )
  if (!grammar) {
    return []
  }

  const findOccurrences = host.findOccurrences ?? findIdentifierOccurrencesInText
  const findDefs = host.findDefinitions ?? findDefinitionsInText
  const excludeDecls = request.includeDeclaration === false

  const filterSites = async (
    grammarId: TreeSitterGrammarId,
    text: string,
    sites: SymbolDefinitionSite[]
  ): Promise<SymbolDefinitionSite[]> => {
    if (!excludeDecls || sites.length === 0) {
      return sites
    }
    const defs = await findDefs(grammarId, text, request.symbolName)
    if (defs.length === 0) {
      return sites
    }
    const defKeys = new Set(defs.map((d) => `${d.line}:${d.column}`))
    return sites.filter((s) => !defKeys.has(`${s.line}:${s.column}`))
  }

  // 1. Current file occurrences from the live open buffer (size-guarded).
  const results: SymbolReferenceTarget[] = []
  if (request.sourceText.length <= MAX_PARSE_BYTES) {
    const rawLocal = await findOccurrences(grammar.id, request.sourceText, request.symbolName)
    const localSites = await filterSites(grammar.id, request.sourceText, rawLocal)
    if (request.signal?.aborted) {
      return []
    }
    for (const site of localSites) {
      results.push({ filePath: request.filePath, relativePath: request.relativePath, ...site })
      if (results.length >= MAX_TOTAL_REFERENCES) {
        return results
      }
    }
  }

  if (!request.worktreePath) {
    return results
  }

  // 2. Cross-file ripgrep + tree-sitter AST filtering (drops comments, strings, and keywords).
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
        maxResults: MAX_RIPGREP_REFERENCE_RESULTS,
        searchLane: 'navigation'
      },
      request.signal
    )
    .catch(() => null)

  if (!searchResult || searchResult.files.length === 0 || request.signal?.aborted) {
    return results
  }

  const candidates = selectRankedCrossFileCandidates(
    searchResult.files,
    request.filePath,
    request.relativePath,
    request.worktreePath,
    grammar.family,
    request.symbolName,
    MAX_REFERENCE_FILES
  )

  if (candidates.length === 0) {
    return results
  }

  const crossFileHits = await mapWithBoundedConcurrency(
    candidates,
    READ_CONCURRENCY,
    async (candidate): Promise<SymbolReferenceTarget[]> => {
      if (request.signal?.aborted) {
        return []
      }
      const fileData = await host.readFile(candidate.filePath).catch(() => null)
      if (
        !fileData ||
        fileData.isBinary ||
        fileData.content.length > MAX_PARSE_BYTES ||
        request.signal?.aborted
      ) {
        return []
      }
      const rawSites = await findOccurrences(
        candidate.grammar.id,
        fileData.content,
        request.symbolName
      )
      const sites = await filterSites(candidate.grammar.id, fileData.content, rawSites)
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

  for (const fileHits of crossFileHits) {
    for (const hit of fileHits) {
      results.push(hit)
      if (results.length >= MAX_TOTAL_REFERENCES) {
        return results
      }
    }
  }
  return results
}
