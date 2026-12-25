import type {
  SearchFileResult,
  SearchOptions
} from '../../../../../shared/file-search/code-search-types'
import { escapeRegex } from '../../../../../shared/text/regex-escaping'
import {
  buildDeclarationPattern,
  buildRipgrepExcludePattern,
  mapWithBoundedConcurrency,
  MAX_DECLARATION_RESULTS,
  selectRankedCrossFileCandidates
} from './definition-candidate-ranking'
import {
  getFamilyIncludePattern,
  type LanguageFamilyId,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import type {
  DefinitionSearchHost,
  ResolveDefinitionRequest,
  SymbolDefinitionTarget
} from './symbol-definition-resolver'
import { MAX_PARSE_BYTES, type SymbolDefinitionSite } from './tree-sitter-runtime'

const MAX_RIPGREP_RESULTS = 200
const MAX_CANDIDATE_FILES = 24
const READ_CONCURRENCY = 6

export type CrossFileDefinitionResult = {
  targets: SymbolDefinitionTarget[]
  hadReadFailure: boolean
}

/** Searches workspace mentions (falling back to declaration lines when capped) and parses candidate files. */
export async function resolveCrossFileDefinitions(
  request: ResolveDefinitionRequest,
  family: LanguageFamilyId,
  host: DefinitionSearchHost,
  findDefs: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
  ) => Promise<SymbolDefinitionSite[]>
): Promise<CrossFileDefinitionResult | null> {
  const textSearch: SearchOptions = {
    query: request.symbolName,
    rootPath: request.worktreePath,
    caseSensitive: true,
    wholeWord: true,
    includePattern: getFamilyIncludePattern(family) || undefined,
    excludePattern: buildRipgrepExcludePattern(request.relativePath, request.worktreePath),
    maxResults: MAX_RIPGREP_RESULTS,
    searchLane: 'navigation'
  }
  let hadReadFailure = false
  const readCandidates = new Set<string>()
  const findInFiles = async (files: SearchFileResult[]): Promise<SymbolDefinitionTarget[]> => {
    const candidates = selectRankedCrossFileCandidates(
      files.filter((file) => !readCandidates.has(file.filePath)),
      request.filePath,
      request.relativePath,
      request.worktreePath,
      family,
      request.symbolName,
      MAX_CANDIDATE_FILES
    )
    const perCandidateResults = await mapWithBoundedConcurrency(
      candidates,
      READ_CONCURRENCY,
      async (candidate): Promise<SymbolDefinitionTarget[]> => {
        if (request.signal?.aborted) {
          return []
        }
        readCandidates.add(candidate.filePath)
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
    return perCandidateResults.flat()
  }

  const mentions = await host.searchFiles(textSearch, request.signal).catch(() => null)
  if (!mentions || mentions.files.length === 0 || request.signal?.aborted) {
    return null
  }
  let targets = await findInFiles(mentions.files)
  const reachedCap = mentions.totalMatches >= MAX_RIPGREP_RESULTS
  // Uses alone can fill the cap, in arbitrary order; then search for the lines that declare it.
  if (targets.length === 0 && reachedCap && !request.signal?.aborted) {
    const declarationSearch: SearchOptions = {
      ...textSearch,
      query: buildDeclarationPattern(escapeRegex(request.symbolName), family),
      useRegex: true,
      wholeWord: false,
      maxResults: MAX_DECLARATION_RESULTS
    }
    const declarations = await host.searchFiles(declarationSearch, request.signal).catch(() => null)
    if (!declarations) {
      return null
    }
    targets = await findInFiles(declarations.files)
  }

  if (request.signal?.aborted) {
    return null
  }
  return { targets, hadReadFailure }
}
