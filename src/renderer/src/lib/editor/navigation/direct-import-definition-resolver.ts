import { resolveThroughBarrelReexports } from './barrel-reexport-resolver'
import {
  buildRelativeImportCandidates,
  isModuleFileExactlyOnDisk,
  isModuleFilePath,
  joinWorktreePath,
  resolveFirstExistingCandidatePaths,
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
import { resolvePackageSiblingDefinitions } from './package-sibling-resolver'
import { stripPythonTripleQuotedStrings } from './polyglot-import-resolvers'
import { resolvePythonFromImport } from './python-from-import-resolver'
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
const PYTHON_DOTS_ONLY_SPECIFIER = /^\.+$/
const PYTHON_MODULE_FILE_EXT = /\.pyi?$/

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

  const followPythonReexport =
    pythonReexportDepth < MAX_PYTHON_REEXPORT_DEPTH
      ? (reexport: ResolveDirectImportParams) =>
          resolveDirectImportDefinitions(reexport, pythonReexportDepth + 1)
      : null

  // 1. ECMAScript / Python / C++ explicit local import (+ multi-hop barrel re-exports for JS/TS).
  const localImport =
    params.reexportAtCursor ??
    findLocalSymbolImport(importText, symbolName, family, { allowNonRelative: allowAliasImports })
  if (params.passive && localImport?.isNamespace) {
    return []
  }
  if (localImport) {
    if (!params.passive && family === 'python' && localImport.specifier.startsWith('.')) {
      const pyHits = await resolvePythonFromImport(
        buildPythonRelativeFromImportMatch(relativePath, localImport),
        params,
        followPythonReexport
      )
      if (signal?.aborted || pyHits.length > 0) {
        return pyHits
      }
    } else {
      const resolvedImport = await resolveSpecifierFrom(relativePath, localImport.specifier)
      if (signal?.aborted) {
        return []
      }
      if (resolvedImport && localImport.isNamespace) {
        return [toModuleStartTarget(resolvedImport)]
      }
      const targetGrammar = resolvedImport
        ? resolveGrammarForFile(resolvedImport.relativePath)
        : null
      if (resolvedImport && targetGrammar) {
        const fileData = await host.readFile(resolvedImport.filePath).catch(() => null)
        if (signal?.aborted) {
          return []
        }
        if (fileData && !fileData.isBinary && fileData.content.length <= MAX_PARSE_BYTES) {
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
    }
  }

  // 2. Language-specific local imports: Rust, PHP, Python absolute packages, Java imports, and C/C++ headers/siblings.
  const langImport = await findLanguageImportMatch(
    family,
    worktreePath,
    relativePath,
    sourceText,
    importText,
    symbolName,
    host.readFile,
    cacheScopeKey
  )
  if (signal?.aborted) {
    return []
  }
  // Plain hover never retries a name its explicit import already bound.
  if (langImport && !langImport.isWildcard && !(params.passive && localImport)) {
    const { pythonSubmoduleCandidates } = langImport
    // Hover only needs declarations in the parent, never a submodule or a re-export walk.
    const langHits =
      pythonSubmoduleCandidates && !params.passive
        ? await resolvePythonFromImport(
            { ...langImport, pythonSubmoduleCandidates },
            params,
            followPythonReexport
          )
        : await resolveLanguageImportCandidates(langImport, params)
    if (signal?.aborted || langHits.length > 0) {
      return langHits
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
    return resolveLanguageImportCandidates(langImport, params)
  }

  return []
}

function buildPythonRelativeFromImportMatch(
  relativePath: string,
  localImport: LocalSymbolImport
): { candidates: string[]; importedName: string; pythonSubmoduleCandidates: string[] } {
  const parentCandidates = buildRelativeImportCandidates(
    relativePath,
    localImport.specifier,
    'python'
  )
  // Dots-only specifiers (`.` / `..`) name an enclosing package, never a sibling `.py` module.
  const candidates = PYTHON_DOTS_ONLY_SPECIFIER.test(localImport.specifier)
    ? parentCandidates.filter((rel) => rel.endsWith('/__init__.py'))
    : parentCandidates.filter((rel) => PYTHON_MODULE_FILE_EXT.test(rel))
  const subSpecifier = localImport.specifier.endsWith('.')
    ? `${localImport.specifier}${localImport.importedName}`
    : `${localImport.specifier}.${localImport.importedName}`
  const pythonSubmoduleCandidates = buildRelativeImportCandidates(
    relativePath,
    subSpecifier,
    'python'
  ).filter((rel) => PYTHON_MODULE_FILE_EXT.test(rel))
  return { candidates, importedName: localImport.importedName, pythonSubmoduleCandidates }
}

async function resolveLanguageImportCandidates(
  langImport: LanguageImportMatch,
  params: ResolveDirectImportParams
): Promise<SymbolDefinitionTarget[]> {
  const { worktreePath, family, signal, host } = params
  const { importedName } = langImport
  const fallbackGrammarId: TreeSitterGrammarId | null =
    family === 'php' || family === 'cpp' ? family : null
  const candidates = importCandidates(langImport, family, params.passive)
  if (candidates.length === 0) {
    return []
  }

  if (langImport.searchAllExisting) {
    const absList = candidates.map((rel) => joinWorktreePath(worktreePath, rel))
    const flags = await host.pathsExist(absList).catch(() => [])
    if (signal?.aborted) {
      return []
    }
    const limit = Math.min(flags.length, candidates.length)
    const maxReads = params.passive ? 1 : MAX_MULTI_CANDIDATE_FILES
    let checked = 0
    for (let i = 0; i < limit && checked < maxReads; i += 1) {
      if (signal?.aborted) {
        return []
      }
      if (!flags[i]) {
        continue
      }
      const filePath = absList[i]
      const relPath = candidates[i]
      if (langImport.isModuleTarget && isModuleFilePath(family, relPath, importedName)) {
        if (await isModuleFileExactlyOnDisk(family, worktreePath, relPath, host.listDir)) {
          return signal?.aborted ? [] : [toModuleStartTarget({ filePath, relativePath: relPath })]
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
        return []
      }
      if (!fileData || fileData.isBinary || fileData.content.length > MAX_PARSE_BYTES) {
        continue
      }
      const sites = await params.findDefs(grammarId, fileData.content, importedName)
      if (signal?.aborted) {
        return []
      }
      if (sites.length > 0) {
        return sites.map((site) => ({ filePath, relativePath: relPath, ...site }))
      }
    }
    return []
  }

  const resolved = await resolveFirstExistingCandidatePaths(
    worktreePath,
    candidates,
    host.pathsExist,
    host.readFile
  )
  if (signal?.aborted || !resolved) {
    return []
  }
  if (langImport.isModuleTarget) {
    return [toModuleStartTarget(resolved)]
  }
  const grammarId = resolveGrammarForFile(resolved.relativePath)?.id ?? fallbackGrammarId
  if (!grammarId) {
    return []
  }
  const fileData = await host.readFile(resolved.filePath).catch(() => null)
  if (
    !fileData ||
    fileData.isBinary ||
    fileData.content.length > MAX_PARSE_BYTES ||
    signal?.aborted
  ) {
    return []
  }
  const sites = await params.findDefs(grammarId, fileData.content, importedName)
  if (sites.length > 0) {
    return sites.map((site) => ({ ...resolved, ...site }))
  }
  return []
}
