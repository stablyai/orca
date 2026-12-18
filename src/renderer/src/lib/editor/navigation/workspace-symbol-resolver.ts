import type {
  SearchOptions,
  SearchResult
} from '../../../../../shared/file-search/code-search-types'
import { normalizeRelativePath } from '../../../../../shared/file-access/cross-platform-path'
import { mapWithBoundedConcurrency } from './definition-candidate-ranking'
import { GRAMMAR_SPECS, resolveGrammarForFile } from './language-grammar-registry'
import { findAllDefinitionsInText } from './navigation-worker-client'
import type { DocumentSymbolKindName } from './tree-sitter-document-queries'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

export type WorkspaceSymbolHit = {
  name: string
  kind: DocumentSymbolKindName
  filePath: string
  relativePath: string
  line: number
  column: number
  endColumn: number
}

export type WorkspaceSymbolSearchHost = {
  searchFiles: (options: SearchOptions, signal?: AbortSignal) => Promise<SearchResult>
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
}

export type SearchWorkspaceSymbolsRequest = {
  worktreePath: string
  query: string
  maxResults?: number
  signal?: AbortSignal
}

const ALL_CODE_EXTENSIONS_PATTERN = `*{${Array.from(
  new Set(GRAMMAR_SPECS.flatMap((spec) => spec.extensions))
).join(',')}}`

const MAX_RIPGREP_RESULTS = 160
const MAX_CANDIDATE_FILES = 16
const READ_CONCURRENCY = 6
const DEFAULT_MAX_RESULTS = 50
const DECLARATION_LINE_HINT =
  /\b(?:function|class|interface|type|enum|const|let|var|def|func|fn|struct|trait|impl|mod|module|namespace|record|typedef)\b|\b(?:contract|library|modifier|event|error)\s+[A-Za-z_$][\w$]*\s*(?:[({]|\bis\b)|\w+\s*\([^)\n]{0,160}\)\s*\{/
const TEST_FILE_PENALTY =
  /(?:^|\/)(?:__tests__|__mocks__|tests?|specs?|fixtures?|mocks?)\/|\.(?:test|spec)\.[^/]+$/i

/** Scores how closely a symbol name matches `query` (0 = no match, higher = better). */
export function scoreWorkspaceSymbolMatch(symbolName: string, rawQuery: string): number {
  const query = rawQuery.trim()
  if (!query || !symbolName) {
    return 0
  }
  if (symbolName === query) {
    return 1000
  }
  const symLower = symbolName.toLowerCase()
  const qLower = query.toLowerCase()
  if (symLower === qLower) {
    return 900
  }
  if (symbolName.startsWith(query)) {
    return 800 - Math.min(200, symbolName.length - query.length)
  }
  if (symLower.startsWith(qLower)) {
    return 700 - Math.min(200, symbolName.length - query.length)
  }
  const subIdx = symLower.indexOf(qLower)
  if (subIdx !== -1) {
    const prev = subIdx > 0 ? symbolName[subIdx - 1] : ''
    const isBoundary =
      prev === '_' ||
      prev === '-' ||
      (prev >= 'a' && prev <= 'z' && symbolName[subIdx] >= 'A' && symbolName[subIdx] <= 'Z')
    return (isBoundary ? 550 : 400) - Math.min(150, subIdx * 3 + symbolName.length)
  }
  return 0
}

/** Searches named code declarations across a worktree using ripgrep prefiltering + tree-sitter verification. */
export async function searchWorkspaceSymbols(
  request: SearchWorkspaceSymbolsRequest,
  host: WorkspaceSymbolSearchHost
): Promise<WorkspaceSymbolHit[]> {
  const query = request.query.trim()
  if (!query || query.length < 2 || !request.worktreePath || request.signal?.aborted) {
    return []
  }

  const maxResults = request.maxResults ?? DEFAULT_MAX_RESULTS
  let searchResult: SearchResult
  try {
    searchResult = await host.searchFiles(
      {
        query,
        rootPath: request.worktreePath,
        caseSensitive: false,
        wholeWord: false,
        includePattern: ALL_CODE_EXTENSIONS_PATTERN || undefined,
        maxResults: MAX_RIPGREP_RESULTS,
        searchLane: 'quick-open'
      },
      request.signal
    )
  } catch (error) {
    if (request.signal?.aborted) {
      return []
    }
    throw error
  }

  if (!searchResult || searchResult.files.length === 0 || request.signal?.aborted) {
    return []
  }

  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const directDeclPattern = new RegExp(
    `\\b(?:function|class|interface|type|enum|const|let|var|def|func|fn|struct|trait|mod|module|namespace|record|typedef|contract|library|modifier|event|error)\\s+[\\w$]*${escapedQuery}`,
    'i'
  )

  const rankedFiles = searchResult.files
    .map((file) => {
      // Why: on POSIX a backslash is a file-name character, so only Windows roots split on it.
      const normalizedRel = normalizeRelativePath(file.relativePath, request.worktreePath)
      const grammar = resolveGrammarForFile(normalizedRel)
      if (!grammar) {
        return null
      }
      let fileScore = 0
      for (const m of file.matches) {
        if (directDeclPattern.test(m.lineContent)) {
          fileScore = Math.max(fileScore, 100)
          break
        }
        if (DECLARATION_LINE_HINT.test(m.lineContent)) {
          fileScore = Math.max(fileScore, 20)
        }
      }
      if (TEST_FILE_PENALTY.test(normalizedRel)) {
        fileScore -= 25
      }
      return { filePath: file.filePath, relativePath: normalizedRel, grammar, fileScore }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)
    .sort((a, b) => b.fileScore - a.fileScore)
    .slice(0, MAX_CANDIDATE_FILES)

  if (rankedFiles.length === 0) {
    return []
  }

  const perFileHits = await mapWithBoundedConcurrency(
    rankedFiles,
    READ_CONCURRENCY,
    async (candidate): Promise<(WorkspaceSymbolHit & { score: number })[]> => {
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
      const symbols = await findAllDefinitionsInText(candidate.grammar.id, fileData.content)
      if (request.signal?.aborted) {
        return []
      }
      const testPenalty = TEST_FILE_PENALTY.test(candidate.relativePath) ? -40 : 0
      const matched: (WorkspaceSymbolHit & { score: number })[] = []
      for (const sym of symbols) {
        const matchScore = scoreWorkspaceSymbolMatch(sym.name, query)
        if (matchScore <= 0) {
          continue
        }
        matched.push({
          name: sym.name,
          kind: sym.kind,
          filePath: candidate.filePath,
          relativePath: candidate.relativePath,
          line: sym.line,
          column: sym.column,
          endColumn: sym.endColumn,
          score: matchScore + testPenalty
        })
      }
      return matched
    }
  )

  if (request.signal?.aborted) {
    return []
  }

  return perFileHits
    .flat()
    .sort(
      (a, b) => b.score - a.score || a.relativePath.localeCompare(b.relativePath) || a.line - b.line
    )
    .slice(0, maxResults)
    .map(({ score: _score, ...hit }) => hit)
}
