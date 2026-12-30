import type {
  SearchFileResult,
  SearchOptions,
  SearchResult
} from '../../../../../shared/file-search/code-search-types'
import { normalizeRelativePath } from '../../../../../shared/file-access/cross-platform-path'
import { escapeRegex } from '../../../../../shared/text/regex-escaping'
import { isTestCodePath } from '#shared/git/status/test-code-path'
import { isRuntimeFileSearchTextWithinLimit } from '@/runtime/files/search/runtime-file-search-bounds'
import { createParsedLineReader } from './parsed-source-lines'
import {
  buildDeclarationPattern,
  buildGoGroupEntryPattern,
  buildRustConstPattern,
  DECLARATION_KEYWORDS,
  mapWithBoundedConcurrency,
  MAX_DECLARATION_RESULTS
} from './definition-candidate-ranking'
import {
  GRAMMAR_SPECS,
  resolveGrammarForFile,
  type LanguageFamilyId
} from './language-grammar-registry'
import { findAllDefinitionsInText, findDeclaringFilePaths } from './navigation-worker-client'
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
  lineContent: string
}

export type WorkspaceSymbolSearchHost = {
  searchFiles: (options: SearchOptions, signal?: AbortSignal) => Promise<SearchResult>
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
}

export type SearchWorkspaceSymbolsRequest = {
  worktreePath: string
  query: string
  /** Applies to each search, separately to object functions, so the final hits always include the first ones. */
  maxResults?: number
  signal?: AbortSignal
  /** Receives the hits found so far when a slower search for more declarations follows. */
  onFirstHits?: (hits: WorkspaceSymbolHit[]) => void
}

type ScoredSymbolHit = WorkspaceSymbolHit & { score: number; isObjectFunction: boolean }

const ALL_CODE_EXTENSIONS_PATTERN = `*{${Array.from(
  new Set(GRAMMAR_SPECS.flatMap((spec) => spec.extensions))
).join(',')}}`

const MAX_RIPGREP_RESULTS = 160
const MAX_CANDIDATE_FILES = 16
const MAX_AMBIGUOUS_FILES = MAX_CANDIDATE_FILES / 2
const READ_CONCURRENCY = 6
const DEFAULT_MAX_RESULTS = 50
const DECLARATION_LINE_HINT = new RegExp(
  `\\b(?:${DECLARATION_KEYWORDS}|impl)\\b|\\w+\\s*\\([^)\\n]{0,160}\\)\\s*\\{`
)
const FUNCTION_VALUE = '(?::.{0,160}?)?=\\s*(?:async\\b|function\\b|class\\b|[(<]|[\\w$]+\\s*=>)'
const OBJECT_START = '^(?:export\\s+)?(?:(?:const|let)\\s+[^;=\\n]{1,160}=|default)\\s*\\{\\s*'
const ONLY_OBJECT_START = new RegExp(`${OBJECT_START}$`)
const TEST_FILE_PENALTY =
  /(?:^|\/)(?:__tests__|__mocks__|tests?|specs?|fixtures?|mocks?)\/|\.(?:test|spec)\.[^/]+$/i

function isTestFile(relativePath: string, family: LanguageFamilyId): boolean {
  // In JavaScript and TypeScript, names like `launch-spec.ts` are mostly real code.
  return (
    TEST_FILE_PENALTY.test(relativePath) ||
    (family !== 'ecmascript' && isTestCodePath(relativePath))
  )
}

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

  const textSearch: SearchOptions = {
    query,
    rootPath: request.worktreePath,
    caseSensitive: false,
    wholeWord: false,
    includePattern: ALL_CODE_EXTENSIONS_PATTERN || undefined,
    maxResults: MAX_RIPGREP_RESULTS,
    searchLane: 'quick-open'
  }
  let mentions: SearchResult
  try {
    mentions = await host.searchFiles(textSearch, request.signal)
  } catch (error) {
    if (request.signal?.aborted) {
      return []
    }
    throw error
  }

  const parsedFiles = new Set<string>()
  const firstHits = await findSymbolsInFiles(mentions.files, query, parsedFiles, request, host)
  if (request.signal?.aborted) {
    return []
  }
  const capped = mentions.totalMatches >= MAX_RIPGREP_RESULTS
  if (!capped && mentions.files.length <= MAX_CANDIDATE_FILES) {
    return firstHits
  }
  const goFiles = mentions.files.filter((file) => file.relativePath.endsWith('.go'))
  const unreadGo = goFiles.filter((file) => !parsedFiles.has(file.filePath))
  // An object function in another file does not replace a Go declaration.
  const isExactDeclaration = (hit: ScoredSymbolHit): boolean =>
    hit.name === query && !hit.isObjectFunction
  if (!capped && (unreadGo.length === 0 || firstHits.some(isExactDeclaration))) {
    return firstHits
  }
  if (firstHits.length > 0) {
    request.onFirstHits?.(firstHits)
  }

  // With --ignore-case ripgrep can lose its literal prefilter here and use 10 to 20 times the CPU.
  const anyCaseName = escapeRegex(query).replace(
    /[a-z]/gi,
    (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`
  )
  // A write looks like a Go group entry. Only try unread files after the normal candidates.
  if (!capped) {
    const pattern = buildGoGroupEntryPattern(`\\w*${anyCaseName}\\w*`)
    const paths = await findDeclaringFilePaths(unreadGo, pattern)
    const groups = unreadGo.filter((file) => paths.includes(file.filePath))
    const more = await findSymbolsInFiles(groups, query, parsedFiles, request, host)
    return request.signal?.aborted ? [] : [...firstHits, ...more].sort(compareHits)
  }
  // Declarations of longer names could fill the cap too, so ask for the exact name.
  const searchDeclarations = (
    pattern: string,
    includePattern = textSearch.includePattern
  ): Promise<SearchResult | null> =>
    host
      .searchFiles(
        {
          ...textSearch,
          includePattern,
          query: pattern,
          useRegex: true,
          caseSensitive: true,
          maxResults: MAX_DECLARATION_RESULTS
        },
        request.signal
      )
      .catch(() => null)
  const isIdentifier = /^[_\p{XID_Start}]\p{XID_Continue}*$/u.test(query)
  const assignments = isIdentifier ? `|${buildPythonAssignmentPattern(anyCaseName)}` : ''
  // Unicode \b can slow ripgrep down tenfold. Use explicit delimiters when they fit.
  const fastPattern = buildDeclarationPattern(anyCaseName, undefined, 'delimiter')
  const declarationPattern = isRuntimeFileSearchTextWithinLimit(fastPattern + assignments)
    ? fastPattern
    : buildDeclarationPattern(anyCaseName)
  const withAssignments = declarationPattern + assignments
  const withProperties = `${withAssignments}|${buildObjectFunctionPattern(anyCaseName)}`
  // If callbacks or Python assignments fill the cap, retry with the more specific patterns.
  const patterns = new Set([withProperties, withAssignments, declarationPattern])
  const declarationFiles = new Map<string, SearchFileResult>()
  for (const pattern of patterns) {
    if (!isRuntimeFileSearchTextWithinLimit(pattern)) {
      continue
    }
    const result = await searchDeclarations(pattern)
    if (!result || request.signal?.aborted) {
      break
    }
    for (const file of result.files) {
      declarationFiles.set(file.filePath, file)
    }
    if (result.totalMatches < MAX_DECLARATION_RESULTS) {
      break
    }
  }
  const laterHits = await findSymbolsInFiles(
    [...declarationFiles.values()],
    query,
    parsedFiles,
    request,
    host
  )
  const hits = [...firstHits, ...laterHits]
  if (
    !request.signal?.aborted &&
    /^[_\p{L}][_\p{L}\p{Nd}]*$/u.test(query) &&
    goFiles.length > 0 &&
    !hits.some(isExactDeclaration)
  ) {
    const groups = await searchDeclarations(buildGoGroupEntryPattern(anyCaseName), '*.go')
    hits.push(...(await findSymbolsInFiles(groups?.files ?? [], query, parsedFiles, request, host)))
  }
  if (
    !request.signal?.aborted &&
    isIdentifier &&
    mentions.files.some((file) => file.relativePath.endsWith('.rs')) &&
    !hits.some(isExactDeclaration)
  ) {
    // Keep TypeScript locals with the same syntax out of the declaration search.
    const constants = await searchDeclarations(buildRustConstPattern(anyCaseName), '*.rs')
    hits.push(
      ...(await findSymbolsInFiles(constants?.files ?? [], query, parsedFiles, request, host))
    )
  }
  return request.signal?.aborted ? [] : hits.sort(compareHits)
}

function compareHits(a: ScoredSymbolHit, b: ScoredSymbolHit): number {
  return (
    b.score - a.score ||
    Number(a.isObjectFunction) - Number(b.isObjectFunction) ||
    a.relativePath.localeCompare(b.relativePath) ||
    a.line - b.line
  )
}

function buildObjectFunctionPattern(name: string): string {
  const arrow = '(?:[\\w$]+\\s*=>|[(<][^;\\n]{0,160}(?:=>|[(,]\\s*$)|(?:\\(\\s*)?$)'
  const property = `\\s*:\\s*(?:async\\s*)?(?:function[\\s*(]|${arrow})`
  const method = '\\s*\\([^)\\n]{0,160}\\)\\s*\\{'
  // The first capture can also match an options callback. The second starts on the declaration line.
  return `(?:^|,)\\s*(${name})${property}|${OBJECT_START}(${name})(?:${property}|${method})`
}

/** For ranking only: writes and calls that look the same would fill the declaration search. */
function buildMemberRankingPattern(name: string): string {
  const classFunction = `^\\s+(${name})\\??\\s*(?:${FUNCTION_VALUE}|\\(\\s*$)`
  const destructuredExport = `^export\\s+(?:const|let|var)\\s*[{[](?:[^=\\n]{0,160}?[^\\w$=])?(${name})(?![\\w$])`
  return `${buildObjectFunctionPattern(name)}|${classFunction}|${destructuredExport}`
}

function buildPythonAssignmentPattern(name: string): string {
  return `^(${name})[ \\t]*(?::[^=\\n]{1,160})?=(?:[^=\\n]|$)`
}

/** Regex source for the indented variables that parsing lists, which are not locals. */
function buildIndentedVariablePattern(name: string, family: LanguageFamilyId): string | null {
  if (family === 'go' || family === 'rust' || family === 'php') {
    return `^\\s*(?:const|var)\\s+(${name})(?![\\w$])`
  }
  if (family !== 'ecmascript') {
    return null
  }
  // Ambient variables have a type and no value, but a `let` like that is mostly a local.
  return `^\\s*(?:(?:const|let|var)\\s+(${name})\\s*${FUNCTION_VALUE}|(?:const|var)\\s+(${name})\\s*:(?:[^=\\n]|=>)*$)`
}

/** Parses the best-ranked files not in `parsedFiles`, adds them to it, and returns their best hits. */
async function findSymbolsInFiles(
  files: readonly SearchFileResult[],
  query: string,
  parsedFiles: Set<string>,
  request: SearchWorkspaceSymbolsRequest,
  host: WorkspaceSymbolSearchHost
): Promise<ScoredSymbolHit[]> {
  const escapedQuery = escapeRegex(query)
  const name = `[\\w$]*${escapedQuery}[\\w$]*`
  const canMatchPythonAssignment = /^\p{XID_Continue}+$/u.test(query)
  const memberPattern = new RegExp(buildMemberRankingPattern(name), 'i')
  const commonJsFunction = new RegExp(
    `^\\s*(?:module\\.)?exports\\.(${name})\\s*(?:${FUNCTION_VALUE}|=\\s*$)`,
    'i'
  )
  const patterns = new Map<LanguageFamilyId, RegExp>()
  const getPattern = (family: LanguageFamilyId): RegExp => {
    let pattern = patterns.get(family)
    if (!pattern) {
      const sources = [
        family === 'python' && canMatchPythonAssignment
          ? buildPythonAssignmentPattern(
              `(?=[_\\p{XID_Start}])\\p{XID_Continue}*${escapedQuery}\\p{XID_Continue}*`
            )
          : null,
        buildIndentedVariablePattern(name, family),
        buildDeclarationPattern(name, family)
      ]
      pattern = new RegExp(sources.filter(Boolean).join('|'), family === 'python' ? 'iu' : 'i')
      patterns.set(family, pattern)
    }
    return pattern
  }

  const candidates = files
    .filter((file) => !parsedFiles.has(file.filePath))
    .map((file) => {
      // Why: on POSIX a backslash is a file-name character, so only Windows roots split on it.
      const normalizedRel = normalizeRelativePath(file.relativePath, request.worktreePath)
      const grammar = resolveGrammarForFile(normalizedRel)
      if (!grammar) {
        return null
      }
      const inTestFile = isTestFile(normalizedRel, grammar.family)
      let fileScore = 0
      let ambiguousScore = 0
      for (const m of file.matches) {
        const member = grammar.family === 'ecmascript' && memberPattern.exec(m.lineContent)
        if (member) {
          const [, callback, objectMember, classFunction, exported] = member
          const declaredName = objectMember ?? exported
          const matchScore = scoreWorkspaceSymbolMatch(
            declaredName ?? callback ?? classFunction,
            query
          )
          // Object functions in test files are mostly mocks, so they rank below lines that match no pattern.
          const isLikelyMock = inTestFile && Boolean(callback ?? objectMember)
          // Rank the rest below named declarations. Those that start a declaration beat calls in const initializers.
          const divisor = declaredName ? 10 : 20
          ambiguousScore = Math.max(ambiguousScore, matchScore / (isLikelyMock ? 45 : divisor))
        }
        const declaration =
          getPattern(grammar.family).exec(m.lineContent) ??
          (grammar.id === 'javascript' && commonJsFunction.exec(m.lineContent))
        if (declaration) {
          const declaredName = declaration.slice(1).find(Boolean) ?? ''
          const matchScore = scoreWorkspaceSymbolMatch(declaredName, query)
          const isPythonAssignment =
            grammar.family === 'python' && canMatchPythonAssignment && declaration[1] !== undefined
          // Repeated assignments like `router = APIRouter()` must not push keyword declarations out of the parse slots.
          fileScore = Math.max(fileScore, isPythonAssignment ? matchScore / 10 : matchScore)
        } else if (DECLARATION_LINE_HINT.test(m.lineContent)) {
          fileScore = Math.max(fileScore, 20)
        }
      }
      if (inTestFile) {
        fileScore -= 25
        ambiguousScore -= 25
      }
      return {
        filePath: file.filePath,
        relativePath: normalizedRel,
        grammar,
        fileScore,
        ambiguousScore
      }
    })
    .filter((item): item is NonNullable<typeof item> => item !== null)

  const compareFiles = (a: (typeof candidates)[number], b: (typeof candidates)[number]): number =>
    b.fileScore - a.fileScore || (a.relativePath < b.relativePath ? -1 : 1)
  // Options callbacks look like object functions, so they must leave parse slots for other files.
  const ambiguousFiles = candidates
    .filter((file) => file.ambiguousScore > file.fileScore)
    .map((file) => ({ ...file, fileScore: file.ambiguousScore }))
    .sort(compareFiles)
    .slice(0, MAX_AMBIGUOUS_FILES)
  const ambiguousPaths = new Set(ambiguousFiles.map((file) => file.filePath))
  const rankedFiles = [
    ...ambiguousFiles,
    ...candidates.filter((file) => !ambiguousPaths.has(file.filePath))
  ]
    .sort(compareFiles)
    .slice(0, MAX_CANDIDATE_FILES)

  const perFileHits = await mapWithBoundedConcurrency(
    rankedFiles,
    READ_CONCURRENCY,
    async (candidate): Promise<ScoredSymbolHit[]> => {
      if (request.signal?.aborted) {
        return []
      }
      parsedFiles.add(candidate.filePath)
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
      const testPenalty = isTestFile(candidate.relativePath, candidate.grammar.family) ? -40 : 0
      const readLine = createParsedLineReader(fileData.content)
      const matched: ScoredSymbolHit[] = []
      for (const sym of symbols) {
        const matchScore = scoreWorkspaceSymbolMatch(sym.name, query)
        if (matchScore <= 0) {
          continue
        }
        const lineContent = readLine(sym.line)
        // An object function starts at its name, unlike `exports.name = () => {}`.
        const isObjectFunction =
          candidate.grammar.family === 'ecmascript' &&
          (sym.kind === 'method'
            ? ONLY_OBJECT_START.test(lineContent.slice(0, sym.column - 1))
            : sym.kind === 'function' && sym.outlineOnly && sym.rangeStartColumn === sym.column)
        matched.push({
          name: sym.name,
          kind: sym.kind,
          filePath: candidate.filePath,
          relativePath: candidate.relativePath,
          line: sym.line,
          column: sym.column,
          endColumn: sym.endColumn,
          lineContent,
          score: matchScore + testPenalty,
          isObjectFunction
        })
      }
      return matched
    }
  )

  const hits = perFileHits.flat().sort(compareHits)
  // Many object functions can share a name, so they must not push out other declarations.
  return [false, true]
    .flatMap((isObjectFunction) =>
      hits
        .filter((hit) => hit.isObjectFunction === isObjectFunction)
        .slice(0, request.maxResults ?? DEFAULT_MAX_RESULTS)
    )
    .sort(compareHits)
}
