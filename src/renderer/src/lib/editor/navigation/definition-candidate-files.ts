import type { SearchFileResult } from '#shared/file-search/code-search-types'
import { normalizeRelativePath } from '#shared/file-access/cross-platform-path'
import {
  mapWithBoundedConcurrency,
  selectRankedCrossFileCandidates
} from './definition-candidate-ranking'
import { isImportedDirectory, type GoPackageQualifier } from './go-package-qualifier'
import type { GrammarSpec } from './language-grammar-registry'
import { canDeclareInGoPackage, directoryOf } from './package-sibling-resolver'
import type { SameFileDefinitions } from './same-file-definition-scan'
import type {
  DefinitionSearchHost,
  ResolveDefinitionRequest,
  SymbolDefinitionTarget
} from './symbol-definition-resolver'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

export const MAX_CANDIDATE_FILES = 24
const READ_CONCURRENCY = 6

/** Reads and parses the files a search found, each once until `forgetRead`. */
export function createCandidateFiles(
  request: ResolveDefinitionRequest,
  host: DefinitionSearchHost,
  grammar: GrammarSpec,
  {
    goPackage,
    owners,
    findDefs
  }: {
    goPackage: GoPackageQualifier | null
    owners: SameFileDefinitions['javaStaticOwners']
    findDefs: NonNullable<DefinitionSearchHost['findDefinitions']>
  }
) {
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
      grammar.family,
      request.symbolName,
      MAX_CANDIDATE_FILES
    )
  const isUnread = (file: SearchFileResult): boolean => !readCandidates.has(file.filePath)
  const findInFiles = async (
    files: SearchFileResult[],
    canDeclare: (fileText: string) => boolean = () => true
  ): Promise<SymbolDefinitionTarget[]> => {
    const unread = files.filter(isUnread)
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
    const hits = perCandidateResults.flat()
    const constants = owners && hits.filter((hit) => hit.javaEnumOwner)
    return constants?.length ? constants : hits
  }
  return {
    findIn: findInFiles,
    isUnread,
    forgetRead: () => readCandidates.clear(),
    /** A failed read may have hidden the definition, so an empty answer is not final. */
    hadReadFailure: () => hadReadFailure
  }
}
