import type {
  SearchFileResult,
  SearchOptions,
  SearchResult
} from '../../../../../shared/file-search/code-search-types'
import { normalizeRelativePath } from '#shared/file-access/cross-platform-path'
import { createCandidateFiles, MAX_CANDIDATE_FILES } from './definition-candidate-files'
import {
  buildRipgrepExcludePattern,
  createTimedLruCache,
  declarationSearches
} from './definition-candidate-ranking'
import { resolveDirectImportDefinitions } from './direct-import-definition-resolver'
import { isNamedByVersionFolder, type GoPackageQualifier } from './go-package-qualifier'
import { toModuleStartTarget } from './import-candidate-paths'
import {
  extractImportSpecifierAtColumn,
  isImportOrExportLine,
  resolveImportTargetPath
} from './import-path-resolver'
import {
  getFamilyIncludePattern,
  resolveGrammarForFile,
  type LanguageFamilyId,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import { resolveModuleMember } from './module-member-resolver'
import { findNamedReexportAtCursor } from './named-reexport-specifiers'
import {
  narrowGoPackageDefinitions,
  resolvePackageSiblingDefinitions
} from './package-sibling-resolver'
import { findJavaTypeImport } from './polyglot-import-resolvers'
import { keepsJavaField } from './java-local-definition'
import {
  lookupSameFileDefinitions,
  privateNameAtCursor,
  type SameFileDefinitions
} from './same-file-definition-scan'
import {
  findDeclaringFilePaths,
  findDefinitionsInText,
  scanSameFileDefinitions
} from './navigation-worker-client'
import { withLineContent } from './parsed-source-lines'
import type { SymbolDefinitionSite } from './tree-sitter-runtime'

export type SymbolDefinitionTarget = SymbolDefinitionSite & {
  filePath: string
  relativePath: string
  /** True when the target is the start of a whole module rather than a declaration. */
  isModule?: boolean
}

export type DefinitionSearchHost = {
  searchFiles: (options: SearchOptions, signal?: AbortSignal) => Promise<SearchResult>
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
  pathsExist: (filePaths: string[], options?: { codedAbsenceOnly?: boolean }) => Promise<boolean[]>
  listDir?: (dirPath: string) => Promise<readonly { name: string; isDirectory: boolean }[]>
  findDefinitions?: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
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
  passive?: boolean
  /** When true (hover), return empty immediately if cursor is already on the symbol's own declaration. */
  stopIfCursorOnOwnDefinition?: boolean
  signal?: AbortSignal
}

const MAX_RIPGREP_RESULTS = 200
const CACHE_MAX_ENTRIES = 64
const CACHE_TTL_MS = 5_000
const PARSED_IMPORT_TEXT_FAMILIES: ReadonlySet<LanguageFamilyId> = new Set([
  'ecmascript',
  'java',
  'php',
  'python',
  'rust'
])

// `crate::` in these Cargo targets is not the crate under `src`.
const RUST_OWN_CRATE_PATH = /(?:^|[\\/])(?:tests|examples|benches|src[\\/]bin)[\\/]/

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

  const remember = (targets: SymbolDefinitionTarget[]): SymbolDefinitionTarget[] => {
    resolutionCache.set(cacheKey, targets)
    return targets
  }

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
      cacheScopeKey,
      importAtCursor.packageMode
    )
    if (request.signal?.aborted) {
      return []
    }
    if (resolvedImport) {
      return remember([toModuleStartTarget(resolvedImport)])
    }
  }

  if (!request.symbolName || request.signal?.aborted) {
    return []
  }

  const reexportAtCursor =
    hasWorktree && grammar.family === 'ecmascript'
      ? findNamedReexportAtCursor(
          request.sourceText,
          request.lineNumber,
          request.column,
          request.symbolName
        )
      : null
  const cursorOnImportLine =
    Boolean(reexportAtCursor) || isImportOrExportLine(request.lineText, grammar.family)

  const lookupSameFile = () =>
    lookupSameFileDefinitions(request, grammar.id, host.findDefinitions, scanSameFileDefinitions)

  // 2. Prefer same-file definitions over imports so shadowing local bindings win.
  // When cursor is on the symbol's own sole declaration (`F12` / `Cmd+Click`), return it so Monaco auto-opens Show Usages / Peek References.
  const pickSameFileResult = (sameFile: SameFileDefinitions): SymbolDefinitionTarget[] | null => {
    if (request.stopIfCursorOnOwnDefinition && sameFile.ownDeclTargets.length > 0) {
      return []
    }
    if (sameFile.targets.length > 0) {
      return sameFile.targets
    }
    return sameFile.ownDeclTargets.length > 0 ? [sameFile.ownDeclTargets[0]] : null
  }

  // `this.#save()` means the private member, not a public `save`. An undeclared `#save` goes on as a plain word.
  const privateName = grammar.family === 'ecmascript' ? privateNameAtCursor(request) : null
  if (privateName) {
    const privateResult = pickSameFileResult(
      await lookupSameFileDefinitions(
        { ...request, symbolName: privateName },
        grammar.id,
        host.findDefinitions,
        scanSameFileDefinitions
      )
    )
    if (request.signal?.aborted) {
      return []
    }
    if (privateResult) {
      return remember(privateResult)
    }
  }

  // An import line's own binding is not its definition, so its same-file sites wait until direct imports miss.
  // These families' import resolvers read the parsed import text, which excludes commented-out imports.
  let sameFile =
    cursorOnImportLine && !PARSED_IMPORT_TEXT_FAMILIES.has(grammar.family)
      ? null
      : await lookupSameFile()
  if (request.signal?.aborted) {
    return []
  }
  if (sameFile?.localBindingTargets.length) {
    // Hover has no declaration line to show for a parameter or loop variable.
    return remember(request.passive ? [] : sameFile.localBindingTargets)
  }
  const goPackage = await confirmGoPackage(
    sameFile?.goPackageQualifier ?? null,
    request,
    host,
    cacheScopeKey
  )
  const findSites = goPackage ? findModuleNames : (host.findDefinitions ?? findDefinitionsInText)
  const owners = sameFile?.javaStaticOwners
  const findDefs: typeof findSites = async (grammarId, content, symbolName) =>
    withLineContent(
      owners
        ? await findDefinitionsInText(grammarId, content, symbolName, owners)
        : await findSites(grammarId, content, symbolName),
      content
    )
  sameFile = await openModuleMember(
    sameFile,
    request,
    grammar.family,
    host,
    findDefs,
    cacheScopeKey
  )
  if (request.signal?.aborted) {
    return []
  }
  // `store.New` names the imported package's `New`, never one in this file or package.
  if (sameFile && goPackage) {
    sameFile = { ...sameFile, targets: [], ownDeclTargets: [], outOfScopeTargets: [] }
  }
  const sameFileResult = sameFile && !cursorOnImportLine ? pickSameFileResult(sameFile) : null
  if (sameFileResult) {
    return remember(sameFileResult)
  }

  // 3. Direct imports, barrel re-exports, Rust/PHP modules, and Go package siblings (no ripgrep).
  if (hasWorktree && !goPackage && !sameFile?.moduleQualifier) {
    const rustAliasedUse = RUST_OWN_CRATE_PATH.test(request.relativePath)
      ? undefined
      : sameFile?.rustAliasedUse
    const directHits = await resolveDirectImportDefinitions({
      worktreePath: request.worktreePath,
      relativePath: request.relativePath,
      sourceText: request.sourceText,
      symbolName: request.symbolName,
      family: grammar.family,
      importStatementsText: sameFile?.importStatementsText ?? null,
      reexportAtCursor: sameFile?.aliasedImport ?? reexportAtCursor,
      passive: request.passive,
      cacheScopeKey,
      signal: request.signal,
      host,
      preferJavaEnum: Boolean(owners),
      // A `use` path cannot name a method, so a re-exporting module's own `fn sum(&self)` is no match.
      findDefs: rustAliasedUse
        ? async (...args) => withLineContent(await findModuleNames(...args), args[1])
        : findDefs,
      ...rustAliasedUse
    })
    if (request.signal?.aborted) {
      return []
    }
    const keepsOwnField = !cursorOnImportLine && keepsJavaField(sameFile, directHits)
    if (directHits.length > 0 && !keepsOwnField) {
      return remember(directHits)
    }
  }

  if (!sameFile || cursorOnImportLine) {
    sameFile ??= await lookupSameFile()
    if (request.signal?.aborted) {
      return []
    }
    const importLineResult = pickSameFileResult(sameFile)
    if (importLineResult) {
      return remember(importLineResult)
    }
  }

  // Function-local definitions out of the cursor's scope stay reachable when nothing else binds the name.
  if (sameFile.outOfScopeTargets.length > 0) {
    return remember(sameFile.outOfScopeTargets)
  }

  if (!hasWorktree || request.disableWorkspaceSearch) {
    return remember([])
  }

  // 4. Cross-file grep-then-parse via ripgrep + tree-sitter.
  const textSearch: SearchOptions = {
    query: request.symbolName,
    rootPath: request.worktreePath,
    caseSensitive: true,
    wholeWord: true,
    includePattern: getFamilyIncludePattern(grammar.family) || undefined,
    excludePattern: buildRipgrepExcludePattern(request.relativePath, request.worktreePath),
    maxResults: MAX_RIPGREP_RESULTS,
    searchLane: 'navigation'
  }
  const candidateFiles = createCandidateFiles(request, host, grammar, {
    goPackage,
    owners,
    findDefs
  })

  const mentions = await host.searchFiles(textSearch, request.signal).catch(() => null)
  if (!mentions || mentions.files.length === 0 || request.signal?.aborted) {
    return []
  }
  // Uses alone can fill the cap, in arbitrary order; then search for the lines that declare it.
  const reachedCap = mentions.totalMatches >= MAX_RIPGREP_RESULTS
  const declarations = createDeclarationSearches(request, host, textSearch, grammar.family)

  const javaImport = grammar.family === 'java' ? findJavaTypeImport(request) : null
  const importedTypes = javaImport
    ? await findImportedJavaTypes(
        request,
        javaImport,
        mentions.files,
        reachedCap,
        declarations.firstSearch,
        candidateFiles.findIn
      )
    : []
  if (importedTypes.length > 0) {
    return remember(importedTypes)
  }
  candidateFiles.forgetRead()

  let results = await candidateFiles.findIn(mentions.files)
  for (const options of declarations.searches) {
    if (results.length || request.signal?.aborted) {
      break
    }
    if (reachedCap) {
      const found = await declarations.search(options)
      if (!found) {
        return []
      }
      results = await candidateFiles.findIn(found.files)
    } else if (!javaImport && mentions.files.length > MAX_CANDIDATE_FILES) {
      // The file cap can hide declarations already visible in the search snippets.
      const unread = mentions.files.filter(candidateFiles.isUnread)
      const declaringPaths = await findDeclaringFilePaths(unread, options.query)
      results = await candidateFiles.findIn(
        unread.filter((file) => declaringPaths.includes(file.filePath))
      )
    }
  }

  if (goPackage && results.length > 1 && !request.signal?.aborted) {
    results = await narrowGoPackageDefinitions(request, host, goPackage.importPath, results).catch(
      () => results
    )
  }
  if (request.signal?.aborted) {
    return []
  }
  if (results.length > 0 || !candidateFiles.hadReadFailure()) {
    resolutionCache.set(cacheKey, results)
  }
  return results
}

/** Searches for the lines that declare the name. The first search runs at most once. */
function createDeclarationSearches(
  request: ResolveDefinitionRequest,
  host: DefinitionSearchHost,
  textSearch: SearchOptions,
  family: LanguageFamilyId
) {
  const searches = declarationSearches(textSearch, family)
  const run = (options: SearchOptions) =>
    host.searchFiles(options, request.signal).catch(() => null)
  let firstResult: Promise<SearchResult | null> | undefined
  const firstSearch = (): Promise<SearchResult | null> => (firstResult ??= run(searches[0]))
  return {
    searches,
    firstSearch,
    search: (options: SearchOptions) => (options === searches[0] ? firstSearch() : run(options))
  }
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

/** `store.open` names the imported module's `open`; this file's own stays the answer when the module has none. */
async function openModuleMember(
  sameFile: SameFileDefinitions | null,
  request: ResolveDefinitionRequest,
  family: LanguageFamilyId,
  host: DefinitionSearchHost,
  findDefs: NonNullable<DefinitionSearchHost['findDefinitions']>,
  cacheScopeKey: string
): Promise<SameFileDefinitions | null> {
  if (!sameFile?.moduleQualifier || !request.worktreePath) {
    return sameFile
  }
  const targets = await resolveModuleMember(sameFile.moduleQualifier, {
    worktreePath: request.worktreePath,
    relativePath: request.relativePath,
    sourceText: request.sourceText,
    symbolName: request.symbolName,
    family,
    passive: request.passive,
    cacheScopeKey,
    signal: request.signal,
    host,
    findDefs
  })
  return targets.length > 0 ? { ...sameFile, targets } : sameFile
}

const findModuleNames: NonNullable<DefinitionSearchHost['findDefinitions']> = async (...args) =>
  (await scanSameFileDefinitions(...args, 1, 1, { moduleScopeOnly: true })).sites

/** Go forbids a package-level name that a file also imports, so a sibling's `v2` rules out the import `store/v2`. */
async function confirmGoPackage(
  qualifier: GoPackageQualifier | null,
  request: ResolveDefinitionRequest,
  host: DefinitionSearchHost,
  cacheScopeKey: string
): Promise<GoPackageQualifier | null> {
  if (!qualifier || !request.worktreePath || !isNamedByVersionFolder(qualifier)) {
    return qualifier
  }
  const siblingDeclarations = await resolvePackageSiblingDefinitions({
    ...request,
    family: 'go',
    symbolName: qualifier.name,
    cacheScopeKey,
    host,
    findDefs: findModuleNames
  })
  return siblingDeclarations.length > 0 ? null : qualifier
}

function buildCacheKey(request: ResolveDefinitionRequest): string {
  const mode = `${request.passive ? 1 : 0}${request.disableWorkspaceSearch ? 1 : 0}${request.stopIfCursorOnOwnDefinition ? 1 : 0}`
  return `${request.runtimeEnvironmentId ?? 'local'}\0${request.worktreeId ?? ''}\0${request.worktreePath}\0${request.modelInstanceId ?? 0}\0${request.filePath}\0${request.contentVersion ?? request.sourceText.length}\0${mode}\0${request.lineNumber}:${request.column}\0${request.symbolName}`
}
