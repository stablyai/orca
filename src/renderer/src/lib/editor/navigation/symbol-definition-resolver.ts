import type {
  SearchOptions,
  SearchResult
} from '../../../../../shared/file-search/code-search-types'
import { resolveCrossFileDefinitions } from './cross-file-definition-resolver'
import { createTimedLruCache } from './definition-candidate-ranking'
import { resolveDirectImportDefinitions } from './direct-import-definition-resolver'
import { isNamedByVersionFolder, type GoPackageQualifier } from './go-package-qualifier'
import { toModuleStartTarget } from './import-candidate-paths'
import {
  extractImportSpecifierAtColumn,
  isImportOrExportLine,
  resolveImportTargetPath
} from './import-path-resolver'
import {
  resolveGrammarForFile,
  type LanguageFamilyId,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import { resolveModuleMember } from './module-member-resolver'
import { findNamedReexportAtCursor } from './named-reexport-specifiers'
import { resolvePackageSiblingDefinitions } from './package-sibling-resolver'
import {
  lookupSameFileDefinitions,
  privateNameAtCursor,
  type SameFileDefinitions
} from './same-file-definition-scan'
import { findDefinitionsInText, scanSameFileDefinitions } from './navigation-worker-client'
import { withLineContent } from './parsed-source-lines'
import type { SymbolDefinitionSite } from './tree-sitter-runtime'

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
  /** The line as parsed, when the target was found in a file read from disk. */
  lineContent?: string
  /** True when the target is the start of a whole module rather than a declaration. */
  isModule?: boolean
}

export type DefinitionSearchHost = {
  searchFiles: (options: SearchOptions, signal?: AbortSignal) => Promise<SearchResult>
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>
  pathsExist: (filePaths: string[], options?: { codedAbsenceOnly?: boolean }) => Promise<boolean[]>
  probePathsExist?: (filePaths: string[]) => Promise<(boolean | null)[]>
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
  onIncomplete?: () => void
  signal?: AbortSignal
}

const CACHE_MAX_ENTRIES = 64
const CACHE_TTL_MS = 5_000
const PARSED_IMPORT_TEXT_FAMILIES: ReadonlySet<LanguageFamilyId> = new Set([
  'ecmascript',
  'php',
  'python',
  'rust'
])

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

  const allowAliasImports = grammar.family === 'ecmascript'
  const cacheScopeKey = `${request.runtimeEnvironmentId ?? 'local'}\0${request.worktreeId ?? ''}`
  const hasWorktree = Boolean(request.worktreePath)
  let incomplete = false
  const markIncomplete = () => {
    incomplete = true
    request.onIncomplete?.()
  }
  const cacheResult = (targets: SymbolDefinitionTarget[]): SymbolDefinitionTarget[] => {
    if (!incomplete) {
      resolutionCache.set(cacheKey, targets)
    }
    return targets
  }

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
      {
        signal: request.signal,
        cacheScopeKey,
        packageMode: importAtCursor.packageMode,
        passive: request.passive,
        probePathsExist: host.probePathsExist,
        onIncomplete: markIncomplete
      }
    )
    if (request.signal?.aborted) {
      return []
    }
    if (resolvedImport) {
      return cacheResult([toModuleStartTarget(resolvedImport)])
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
      resolutionCache.set(cacheKey, privateResult)
      return privateResult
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
  if (sameFile?.localBindingTarget) {
    // Hover has no declaration line to show for a parameter or loop variable.
    const localResult = request.passive ? [] : [sameFile.localBindingTarget]
    resolutionCache.set(cacheKey, localResult)
    return localResult
  }
  const goPackage = await confirmGoPackage(
    sameFile?.goPackageQualifier ?? null,
    request,
    host,
    cacheScopeKey
  )
  const findSites = goPackage ? findGoPackageNames : (host.findDefinitions ?? findDefinitionsInText)
  const findDefs: typeof findSites = async (grammarId, content, symbolName) =>
    withLineContent(await findSites(grammarId, content, symbolName), content)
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
    return cacheResult(sameFileResult)
  }

  // 3. Direct imports, barrel re-exports, Rust/PHP modules, and Go package siblings (no ripgrep).
  if (hasWorktree && !goPackage && !sameFile?.moduleQualifier) {
    const directHits = await resolveDirectImportDefinitions({
      worktreePath: request.worktreePath,
      relativePath: request.relativePath,
      sourceText: request.sourceText,
      symbolName: request.symbolName,
      family: grammar.family,
      importStatementsText: sameFile?.importStatementsText ?? null,
      reexportAtCursor,
      passive: request.passive,
      cacheScopeKey,
      signal: request.signal,
      onIncomplete: markIncomplete,
      host,
      findDefs
    })
    if (request.signal?.aborted) {
      return []
    }
    if (directHits.length > 0) {
      return cacheResult(directHits)
    }
  }

  if (!sameFile || cursorOnImportLine) {
    sameFile ??= await lookupSameFile()
    if (request.signal?.aborted) {
      return []
    }
    const importLineResult = pickSameFileResult(sameFile)
    if (importLineResult) {
      return cacheResult(importLineResult)
    }
  }

  // Function-local definitions out of the cursor's scope stay reachable when nothing else binds the name.
  if (sameFile.outOfScopeTargets.length > 0) {
    return cacheResult(sameFile.outOfScopeTargets)
  }

  if (!hasWorktree || request.disableWorkspaceSearch) {
    return cacheResult([])
  }

  // 4. Cross-file grep-then-parse via ripgrep + tree-sitter.
  const crossFile = await resolveCrossFileDefinitions(
    request,
    grammar.family,
    host,
    findDefs,
    goPackage
  )
  if (!crossFile || request.signal?.aborted) {
    return []
  }
  if (!incomplete && (crossFile.targets.length > 0 || !crossFile.hadReadFailure)) {
    resolutionCache.set(cacheKey, crossFile.targets)
  }
  return crossFile.targets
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

const findGoPackageNames: typeof findDefinitionsInText = async (...args) =>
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
    findDefs: findGoPackageNames
  })
  return siblingDeclarations.length > 0 ? null : qualifier
}

function buildCacheKey(request: ResolveDefinitionRequest): string {
  const mode = `${request.passive ? 1 : 0}${request.disableWorkspaceSearch ? 1 : 0}${request.stopIfCursorOnOwnDefinition ? 1 : 0}`
  return `${request.runtimeEnvironmentId ?? 'local'}\0${request.worktreeId ?? ''}\0${request.worktreePath}\0${request.modelInstanceId ?? 0}\0${request.filePath}\0${request.contentVersion ?? request.sourceText.length}\0${mode}\0${request.lineNumber}:${request.column}\0${request.symbolName}`
}
