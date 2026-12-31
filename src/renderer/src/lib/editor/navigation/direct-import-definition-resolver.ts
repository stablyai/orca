import { resolveThroughBarrelReexports } from './barrel-reexport-resolver'
import {
  isModuleFileExactlyOnDisk,
  isModuleFilePath,
  joinWorktreePath,
  probeFirstExistingCandidatePath,
  probePathsExistChunked,
  toModuleStartTarget
} from './import-candidate-paths'
import {
  findLocalSymbolImport,
  resolveImportTargetPath,
  type LocalSymbolImport
} from './import-path-resolver'
import {
  resolveGrammarForFile,
  type LanguageFamilyId,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import { findLanguageImportMatch } from './language-import-match'
import { importCandidates, type LanguageImportMatch } from './language-import-resolvers'
import { findPythonReexportAlias, scanSameFileDefinitions } from './navigation-worker-client'
import { resolvePackageSiblingDefinitions } from './package-sibling-resolver'
import { withLineContent } from './parsed-source-lines'
import {
  findPythonAbsoluteSymbolImport,
  stripPythonTripleQuotedStrings
} from './polyglot-import-resolvers'
import {
  resolvePythonFromImport,
  resolveRelativePythonPackageMember
} from './python-from-import-resolver'
import { loadPythonWorkspaceRoots } from './python-workspace-roots'
import type { DefinitionSearchHost, SymbolDefinitionTarget } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES, type SymbolDefinitionSite } from './tree-sitter-runtime'

export type ResolveDirectImportParams = {
  worktreePath: string
  relativePath: string
  sourceText: string
  symbolName: string
  family: LanguageFamilyId
  /** Real import statements from the syntax tree; null falls back to scanning `sourceText`. */
  importStatementsText: string | null
  passive?: boolean
  /** Lets a passive lookup answer with the module of an absolute Python import, which takes one existence batch. */
  includePythonModules?: boolean
  reexportAtCursor: LocalSymbolImport | null
  cacheScopeKey: string
  signal?: AbortSignal
  host: DefinitionSearchHost
  findDefs: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
  ) => Promise<SymbolDefinitionSite[]>
}

const MAX_MULTI_CANDIDATE_FILES = 8
const MAX_PYTHON_REEXPORT_DEPTH = 4
const PYTHON_PACKAGE_INIT_PATH = /(?:^|\/)__init__\.py$/

/** Resolves a symbol directly via local imports, barrel re-exports, Rust/PHP modules, or Go package siblings (no workspace ripgrep). */
export async function resolveDirectImportDefinitions(
  params: ResolveDirectImportParams,
  pythonReexportDepth = 0
): Promise<SymbolDefinitionTarget[]> {
  const {
    worktreePath,
    relativePath,
    sourceText,
    symbolName,
    family,
    importStatementsText,
    cacheScopeKey,
    signal,
    host
  } = params
  const allowAliasImports = family === 'ecmascript'
  const importText =
    importStatementsText ??
    (family === 'python' ? stripPythonTripleQuotedStrings(sourceText) : sourceText)

  const resolveSpecifierFrom = (fromRel: string, specifier: string) =>
    resolveImportTargetPath(
      worktreePath,
      fromRel,
      specifier,
      family,
      host.pathsExist,
      host.readFile,
      signal,
      cacheScopeKey,
      undefined,
      params.passive
    )

  // 1. ECMAScript / Python / C++ explicit local import (+ multi-hop barrel re-exports for JS/TS).
  const localImport =
    params.reexportAtCursor ??
    findLocalSymbolImport(importText, symbolName, family, { allowNonRelative: allowAliasImports })
  if (params.passive && localImport?.isNamespace) {
    return []
  }
  if (localImport) {
    const resolvedImport = await resolveSpecifierFrom(relativePath, localImport.specifier)
    if (signal?.aborted) {
      return []
    }
    if (resolvedImport && localImport.isNamespace) {
      return [toModuleStartTarget(resolvedImport)]
    }
    const targetGrammar = resolvedImport ? resolveGrammarForFile(resolvedImport.relativePath) : null
    let targetContent: string | null = null
    if (resolvedImport && targetGrammar) {
      const fileData = await host.readFile(resolvedImport.filePath).catch(() => null)
      if (signal?.aborted) {
        return []
      }
      if (fileData && !fileData.isBinary && fileData.content.length <= MAX_PARSE_BYTES) {
        targetContent = fileData.content
        if (family === 'ecmascript' && targetGrammar.family === 'ecmascript') {
          const moduleHits = await resolveThroughBarrelReexports({
            passive: params.passive,
            startFilePath: resolvedImport.filePath,
            startRelativePath: resolvedImport.relativePath,
            startContent: fileData.content,
            startGrammar: targetGrammar.id,
            symbolName: localImport.isDefault ? 'default' : localImport.importedName,
            resolveSpecifier: resolveSpecifierFrom,
            readFile: host.readFile,
            signal
          })
          if (signal?.aborted || moduleHits.length > 0) {
            return moduleHits
          }
        } else if (!localImport.isDefault) {
          // A nested def can appear in a file-wide name search without binding the package export.
          if (family === 'python' && !params.passive && localImport.specifier.startsWith('.')) {
            const renamed = await resolvePythonPackageAlias(
              resolvedImport.relativePath,
              targetContent,
              localImport.importedName,
              params,
              resolveSpecifierFrom
            )
            if (renamed) {
              return renamed
            }
          }
          const sites = await params.findDefs(
            targetGrammar.id,
            fileData.content,
            localImport.importedName
          )
          if (signal?.aborted) {
            return []
          }
          if (sites.length > 0) {
            return sites.map((site) => ({ ...resolvedImport, ...site }))
          }
        }
      }
    }
    // `from .pkg import name` binds the submodule `pkg/name.py` unless `pkg/__init__.py` defines or imports `name`.
    if (
      !params.passive &&
      family === 'python' &&
      localImport.specifier.startsWith('.') &&
      (!resolvedImport || PYTHON_PACKAGE_INIT_PATH.test(resolvedImport.relativePath))
    ) {
      const memberHits = await resolveRelativePythonPackageMember(
        { localImport, resolvedImport, targetContent, resolveFrom: resolveSpecifierFrom },
        params,
        pythonReexportDepth < MAX_PYTHON_REEXPORT_DEPTH
          ? (reexport) => resolveDirectImportDefinitions(reexport, pythonReexportDepth + 1)
          : null
      )
      if (signal?.aborted || memberHits.length > 0) {
        return memberHits
      }
    }
  }

  // 2. Language-specific local imports: Rust, PHP, Python absolute packages, Java imports, and C/C++ headers/siblings.
  const langImport = await findLanguageImportMatch({
    family,
    worktreePath,
    relativePath,
    sourceText,
    importText,
    symbolName,
    readFile: host.readFile,
    cacheScopeKey
  })
  if (signal?.aborted) {
    return []
  }
  // Plain hover never retries a name its explicit import already bound.
  if (langImport && !langImport.isWildcard && !(params.passive && localImport)) {
    const attempt = await resolveLanguageImportAttempt(langImport, params, pythonReexportDepth)
    if (signal?.aborted || attempt.targets.length > 0) {
      return attempt.targets
    }
    if (
      family === 'python' &&
      !attempt.foundExisting &&
      !attempt.probeFailed &&
      !(params.passive && !params.includePythonModules && langImport.isModuleTarget)
    ) {
      const workspaceHits = await resolvePythonWorkspaceFallback(
        attempt,
        importText,
        params,
        pythonReexportDepth
      )
      if (signal?.aborted || workspaceHits.length > 0) {
        return workspaceHits
      }
    }
  }

  // 3. Same-package sibling files for Go (`.go`) and Java (`.java`) (checked before Java wildcard imports per JLS §6.4.1).
  if (family === 'go' || family === 'java') {
    const siblingHits = await resolvePackageSiblingDefinitions({
      family,
      passive: params.passive,
      worktreePath,
      relativePath,
      sourceText,
      symbolName,
      cacheScopeKey,
      signal,
      host,
      findDefs: params.findDefs
    })
    if (signal?.aborted || siblingHits.length > 0) {
      return siblingHits
    }
  }

  if (!params.passive && langImport?.isWildcard) {
    return (await resolveLanguageImportCandidates(langImport, params)).targets
  }

  return []
}

type LanguageImportAttempt = {
  targets: SymbolDefinitionTarget[]
  foundExisting: boolean
  probeFailed?: boolean
  probedCandidates: readonly string[]
  probedSubmoduleCandidates?: readonly string[]
}

async function resolveLanguageImportAttempt(
  langImport: LanguageImportMatch,
  params: ResolveDirectImportParams,
  pythonReexportDepth: number
): Promise<LanguageImportAttempt> {
  const { pythonSubmoduleCandidates } = langImport
  // Hover only needs declarations in the parent, or the module itself when asked, never a re-export walk.
  if (pythonSubmoduleCandidates && (!params.passive || params.includePythonModules)) {
    return resolvePythonFromImport(
      { ...langImport, pythonSubmoduleCandidates },
      params,
      !params.passive && pythonReexportDepth < MAX_PYTHON_REEXPORT_DEPTH
        ? (reexport) => resolveDirectImportDefinitions(reexport, pythonReexportDepth + 1)
        : null
    )
  }
  return resolveLanguageImportCandidates(langImport, params)
}

async function resolvePythonWorkspaceFallback(
  primaryAttempt: LanguageImportAttempt,
  importText: string,
  params: ResolveDirectImportParams,
  pythonReexportDepth: number
): Promise<SymbolDefinitionTarget[]> {
  const workspaceRoots = await loadPythonWorkspaceRoots(
    params.worktreePath,
    params.host.readFile,
    params.host.listDir,
    params.cacheScopeKey
  )
  if (params.signal?.aborted || workspaceRoots.length === 0) {
    return []
  }
  const workspaceMatch = findPythonAbsoluteSymbolImport(importText, params.symbolName, {
    onlyRoots: workspaceRoots
  })
  if (!workspaceMatch) {
    return []
  }
  const seenCandidates = new Set(primaryAttempt.probedCandidates)
  const candidates = workspaceMatch.candidates.filter((c) => !seenCandidates.has(c))
  const seenSubmodules = new Set(primaryAttempt.probedSubmoduleCandidates ?? [])
  const pythonSubmoduleCandidates = workspaceMatch.pythonSubmoduleCandidates?.filter(
    (c) => !seenSubmodules.has(c)
  )
  if (candidates.length === 0 && (pythonSubmoduleCandidates?.length ?? 0) === 0) {
    return []
  }
  const fallbackMatch: LanguageImportMatch = {
    ...workspaceMatch,
    candidates,
    ...(pythonSubmoduleCandidates ? { pythonSubmoduleCandidates } : {})
  }
  return (await resolveLanguageImportAttempt(fallbackMatch, params, pythonReexportDepth)).targets
}

async function resolveLanguageImportCandidates(
  langImport: LanguageImportMatch,
  params: ResolveDirectImportParams
): Promise<LanguageImportAttempt> {
  const { worktreePath, family, signal, host } = params
  const { importedName } = langImport
  const fallbackGrammarId: TreeSitterGrammarId | null =
    family === 'php' || family === 'cpp' ? family : null
  const candidates = importCandidates(
    langImport,
    family,
    params.passive && !params.includePythonModules
  )
  if (candidates.length === 0) {
    return { targets: [], foundExisting: false, probedCandidates: [] }
  }
  const probedCandidates = candidates

  if (langImport.searchAllExisting) {
    const absList = candidates.map((rel) => joinWorktreePath(worktreePath, rel))
    const flags = await probePathsExistChunked(absList, host.pathsExist, signal)
    if (signal?.aborted) {
      return { targets: [], foundExisting: false, probedCandidates }
    }
    if (!flags) {
      return { targets: [], foundExisting: false, probeFailed: true, probedCandidates }
    }
    const limit = Math.min(flags.length, candidates.length)
    const maxReads = params.passive ? 1 : MAX_MULTI_CANDIDATE_FILES
    let checked = 0
    let foundExisting = false
    for (let i = 0; i < limit && checked < maxReads; i += 1) {
      if (signal?.aborted) {
        return { targets: [], foundExisting, probedCandidates }
      }
      if (!flags[i]) {
        continue
      }
      foundExisting = true
      const filePath = absList[i]
      const relPath = candidates[i]
      if (langImport.isModuleTarget && isModuleFilePath(family, relPath, importedName)) {
        if (await isModuleFileExactlyOnDisk(family, worktreePath, relPath, host.listDir)) {
          return signal?.aborted
            ? { targets: [], foundExisting, probedCandidates }
            : {
                targets: [toModuleStartTarget({ filePath, relativePath: relPath })],
                foundExisting,
                probedCandidates
              }
        }
        // A case-insensitive alias of the module file (`Expr.rs` for `expr.rs`), not a file of its own.
        continue
      }
      const grammarId = resolveGrammarForFile(relPath)?.id ?? fallbackGrammarId
      if (!grammarId) {
        continue
      }
      checked += 1
      const fileData = await host.readFile(filePath).catch(() => null)
      if (signal?.aborted) {
        return { targets: [], foundExisting, probedCandidates }
      }
      if (!fileData || fileData.isBinary || fileData.content.length > MAX_PARSE_BYTES) {
        continue
      }
      const sites = await params.findDefs(grammarId, fileData.content, importedName)
      if (signal?.aborted) {
        return { targets: [], foundExisting, probedCandidates }
      }
      if (sites.length > 0) {
        return {
          targets: sites.map((site) => ({ filePath, relativePath: relPath, ...site })),
          foundExisting,
          probedCandidates
        }
      }
    }
    return { targets: [], foundExisting, probedCandidates }
  }

  const { target: resolved, probeFailed } = await probeFirstExistingCandidatePath(
    worktreePath,
    candidates,
    host.pathsExist,
    host.readFile,
    signal
  )
  if (signal?.aborted) {
    return { targets: [], foundExisting: false, probedCandidates }
  }
  if (!resolved) {
    return { targets: [], foundExisting: false, probeFailed, probedCandidates }
  }
  if (langImport.isModuleTarget) {
    return { targets: [toModuleStartTarget(resolved)], foundExisting: true, probedCandidates }
  }
  const grammarId = resolveGrammarForFile(resolved.relativePath)?.id ?? fallbackGrammarId
  if (!grammarId) {
    return { targets: [], foundExisting: true, probedCandidates }
  }
  const fileData = await host.readFile(resolved.filePath).catch(() => null)
  if (
    !fileData ||
    fileData.isBinary ||
    fileData.content.length > MAX_PARSE_BYTES ||
    signal?.aborted
  ) {
    return { targets: [], foundExisting: true, probedCandidates }
  }
  const sites = await params.findDefs(grammarId, fileData.content, importedName)
  if (sites.length > 0) {
    return {
      targets: sites.map((site) => ({ ...resolved, ...site })),
      foundExisting: true,
      probedCandidates
    }
  }
  return { targets: [], foundExisting: true, probedCandidates }
}

// null leaves the existing submodule lookup in charge. A confirmed alias binds the name itself.
async function resolvePythonPackageAlias(
  path: string,
  content: string,
  name: string,
  { host, signal }: ResolveDirectImportParams,
  resolveFrom: (path: string, specifier: string) => ReturnType<typeof resolveImportTargetPath>
): Promise<SymbolDefinitionTarget[] | null> {
  if (!PYTHON_PACKAGE_INIT_PATH.test(path) || !content.includes(name) || !/\bas\b/.test(content)) {
    return null
  }
  const alias = await findPythonReexportAlias(content, name)
  if (signal?.aborted) {
    return []
  }
  if (!alias) {
    return null
  }
  const target = await resolveFrom(path, alias.specifier)
  if (!target || signal?.aborted) {
    return []
  }
  const data = await host.readFile(target.filePath).catch(() => null)
  if (!data || data.isBinary || data.content.length > MAX_PARSE_BYTES || signal?.aborted) {
    return []
  }
  // A class method with the original name cannot be imported from the module.
  const { sites } = await scanSameFileDefinitions(
    'python',
    data.content,
    alias.importedName,
    1,
    1,
    {
      moduleScopeOnly: true
    }
  )
  return signal?.aborted
    ? []
    : withLineContent(sites, data.content).map((site) => ({ ...target, ...site }))
}
