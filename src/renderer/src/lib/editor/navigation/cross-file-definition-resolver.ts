import { normalizeRelativePath } from '#shared/file-access/cross-platform-path'
import type {
  SearchFileResult,
  SearchOptions,
  SearchResult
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
  isImportedDirectory,
  matchesGoPackageQualifier,
  type GoPackageQualifier
} from './go-package-qualifier'
import {
  getFamilyIncludePattern,
  type LanguageFamilyId,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import { findDeclaringFilePaths } from './navigation-worker-client'
import { extractGoPackageName } from './package-sibling-resolver'
import { findJavaTypeImport } from './polyglot-import-resolvers'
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
  ) => Promise<SymbolDefinitionSite[]>,
  goPackage: GoPackageQualifier | null = null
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
  const isInImportedDirectory = (file: SearchFileResult): boolean =>
    goPackage !== null &&
    isImportedDirectory(
      goPackage,
      directoryOf(normalizeRelativePath(file.relativePath, request.worktreePath))
    )
  const rankCandidates = (files: SearchFileResult[]) =>
    selectRankedCrossFileCandidates(
      files,
      request.filePath,
      request.relativePath,
      request.worktreePath,
      family,
      request.symbolName,
      MAX_CANDIDATE_FILES
    )
  const findInFiles = async (
    files: SearchFileResult[],
    canDeclare: (fileText: string) => boolean = () => true
  ): Promise<SymbolDefinitionTarget[]> => {
    const unread = files.filter((file) => !readCandidates.has(file.filePath))
    // Files nearer the caller can fill the candidate cap, so the imported directory goes first.
    const candidates = [
      ...rankCandidates(unread.filter(isInImportedDirectory)),
      ...rankCandidates(unread.filter((file) => !isInImportedDirectory(file)))
    ].slice(0, MAX_CANDIDATE_FILES)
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
        if (
          !canDeclare(fileData.content) ||
          !canDeclareInGoPackage(goPackage, request, candidate.relativePath, fileData.content)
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
  // Uses alone can fill the cap, in arbitrary order; then search for the lines that declare it.
  const reachedCap = mentions.totalMatches >= MAX_RIPGREP_RESULTS
  const declarationSearch: SearchOptions = {
    ...textSearch,
    query: buildDeclarationPattern(escapeRegex(request.symbolName), family),
    useRegex: true,
    wholeWord: false,
    maxResults: MAX_DECLARATION_RESULTS
  }
  let declarationResult: Promise<SearchResult | null> | undefined
  const searchDeclarations = (): Promise<SearchResult | null> =>
    (declarationResult ??= host.searchFiles(declarationSearch, request.signal).catch(() => null))

  const javaImport = family === 'java' ? findJavaTypeImport(request) : null
  const importedTypes = javaImport
    ? await findImportedJavaTypes(
        request,
        javaImport,
        mentions.files,
        reachedCap,
        searchDeclarations,
        findInFiles
      )
    : []
  if (request.signal?.aborted) {
    return null
  }
  if (importedTypes.length > 0) {
    return { targets: importedTypes, hadReadFailure }
  }
  readCandidates.clear()

  let targets = await findInFiles(mentions.files)
  if (targets.length === 0 && !request.signal?.aborted) {
    if (reachedCap) {
      const declarations = await searchDeclarations()
      if (!declarations) {
        return null
      }
      targets = await findInFiles(declarations.files)
    } else if (!javaImport && mentions.files.length > MAX_CANDIDATE_FILES) {
      // The file cap can hide declarations already visible in the search snippets.
      const unread = mentions.files.filter((file) => !readCandidates.has(file.filePath))
      const declaringPaths = await findDeclaringFilePaths(unread, declarationSearch.query)
      targets = await findInFiles(unread.filter((file) => declaringPaths.includes(file.filePath)))
    }
  }

  if (request.signal?.aborted) {
    return null
  }
  return { targets, hadReadFailure }
}

/** `import b.B;` names one type, so a same-named type of another package is not a match. */
async function findImportedJavaTypes(
  request: ResolveDefinitionRequest,
  javaImport: NonNullable<ReturnType<typeof findJavaTypeImport>>,
  mentions: SearchFileResult[],
  reachedCap: boolean,
  searchDeclarations: () => Promise<SearchResult | null>,
  findInFiles: (
    files: SearchFileResult[],
    canDeclare: (fileText: string) => boolean
  ) => Promise<SymbolDefinitionTarget[]>
): Promise<SymbolDefinitionTarget[]> {
  const findImported = (files: SearchFileResult[]): Promise<SymbolDefinitionTarget[]> =>
    findInFiles(
      files.filter((file) =>
        javaImport.isNamedLike(normalizeRelativePath(file.relativePath, request.worktreePath))
      ),
      javaImport.isDeclaredIn
    )
  let imported = await findImported(mentions)
  if (imported.length === 0 && reachedCap && !request.signal?.aborted) {
    const declarations = await searchDeclarations()
    imported = await findImported(declarations?.files ?? [])
  }
  return request.signal?.aborted ? [] : imported
}

/** Every file can, unless the symbol is qualified by an imported package that the file is not part of. */
function canDeclareInGoPackage(
  qualifier: GoPackageQualifier | null,
  request: ResolveDefinitionRequest,
  relativePath: string,
  content: string
): boolean {
  if (!qualifier) {
    return true
  }
  const packageName = extractGoPackageName(content)
  const directory = directoryOf(relativePath)
  // An external test (`package store_test`) shares its directory with the package it imports.
  const isOwnPackage =
    directory === directoryOf(normalizeRelativePath(request.relativePath, request.worktreePath)) &&
    packageName === extractGoPackageName(request.sourceText)
  return !isOwnPackage && matchesGoPackageQualifier(qualifier, packageName, directory)
}

function directoryOf(relativePath: string): string {
  return relativePath.slice(0, Math.max(relativePath.lastIndexOf('/'), 0))
}
