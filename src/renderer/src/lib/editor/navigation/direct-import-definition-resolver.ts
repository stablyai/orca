import { resolveThroughBarrelReexports } from './barrel-reexport-resolver'
import { joinWorktreePath, resolveFirstExistingCandidatePaths } from './import-candidate-paths'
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
import {
  findPhpLocalSymbolImport,
  findRustLocalSymbolImport,
  type LanguageImportMatch
} from './language-import-resolvers'
import { resolvePackageSiblingDefinitions } from './package-sibling-resolver'
import {
  findCppLocalSymbolCandidates,
  findJavaLocalSymbolImport,
  findPythonAbsoluteSymbolImport,
  stripPythonTripleQuotedStrings
} from './polyglot-import-resolvers'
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
// Plain hover sends one existence batch of at most this many paths.
const MAX_PASSIVE_PROBES = 16

/** Resolves a symbol directly via local imports, barrel re-exports, Rust/PHP modules, or Go package siblings (no workspace ripgrep). */
export async function resolveDirectImportDefinitions(
  params: ResolveDirectImportParams
): Promise<SymbolDefinitionTarget[]> {
  const {
    worktreePath,
    relativePath,
    sourceText,
    symbolName,
    family,
    importStatementsText,
    reexportAtCursor,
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
      cacheScopeKey
    )

  // 1. ECMAScript / Python / C++ explicit local import (+ multi-hop barrel re-exports for JS/TS).
  const localImport =
    reexportAtCursor ??
    findLocalSymbolImport(importText, symbolName, family, { allowNonRelative: allowAliasImports })
  if (localImport) {
    const resolvedImport = await resolveSpecifierFrom(relativePath, localImport.specifier)
    if (signal?.aborted) {
      return []
    }
    const targetGrammar = resolvedImport ? resolveGrammarForFile(resolvedImport.relativePath) : null
    if (resolvedImport && targetGrammar) {
      const fileData = await host.readFile(resolvedImport.filePath).catch(() => null)
      if (signal?.aborted) {
        return []
      }
      if (fileData && !fileData.isBinary && fileData.content.length <= MAX_PARSE_BYTES) {
        if (family === 'ecmascript' && targetGrammar.family === 'ecmascript') {
          const moduleHits = await resolveThroughBarrelReexports({
            maxHops: params.passive ? 0 : undefined,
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
  if (langImport && !langImport.isWildcard) {
    const langHits = await resolveLanguageImportCandidates(langImport, params)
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

async function findLanguageImportMatch(
  family: LanguageFamilyId,
  worktreePath: string,
  relativePath: string,
  sourceText: string,
  importText: string,
  symbolName: string,
  readFile: DefinitionSearchHost['readFile'],
  cacheScopeKey: string
): Promise<LanguageImportMatch | null> {
  if (family === 'rust') {
    return findRustLocalSymbolImport(sourceText, relativePath, symbolName)
  }
  if (family === 'php') {
    return findPhpLocalSymbolImport(
      worktreePath,
      relativePath,
      sourceText,
      symbolName,
      readFile,
      cacheScopeKey
    )
  }
  if (family === 'python') {
    return findPythonAbsoluteSymbolImport(importText, symbolName)
  }
  if (family === 'java') {
    return findJavaLocalSymbolImport(sourceText, relativePath, symbolName)
  }
  if (family === 'cpp') {
    return findCppLocalSymbolCandidates(sourceText, relativePath, symbolName)
  }
  return null
}

async function resolveLanguageImportCandidates(
  langImport: LanguageImportMatch,
  params: ResolveDirectImportParams
): Promise<SymbolDefinitionTarget[]> {
  const { worktreePath, family, signal, host } = params
  const fallbackGrammarId: TreeSitterGrammarId | null =
    family === 'php' || family === 'cpp' ? family : null
  const candidates = langImport.candidates.slice(0, params.passive ? MAX_PASSIVE_PROBES : undefined)

  if (langImport.searchAllExisting) {
    const absList = candidates.map((rel) => joinWorktreePath(worktreePath, rel))
    const flags = await host.pathsExist(absList).catch(() => [])
    if (signal?.aborted) {
      return []
    }
    const limit = Math.min(flags.length, candidates.length)
    const maxReads = params.passive ? 1 : MAX_MULTI_CANDIDATE_FILES
    let checked = 0
    let pythonModuleFallback: SymbolDefinitionTarget | null = null
    for (let i = 0; i < limit && checked < maxReads; i += 1) {
      if (signal?.aborted) {
        return []
      }
      if (!flags[i]) {
        continue
      }
      const filePath = absList[i]
      const relPath = candidates[i]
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
      const sites = await params.findDefs(grammarId, fileData.content, langImport.importedName)
      if (signal?.aborted) {
        return []
      }
      if (sites.length > 0) {
        return sites.map((site) => ({ filePath, relativePath: relPath, ...site }))
      }
      if (
        family === 'python' &&
        !pythonModuleFallback &&
        isPythonSubmodulePath(relPath, langImport.importedName)
      ) {
        pythonModuleFallback = {
          filePath,
          relativePath: relPath,
          line: 1,
          column: 1,
          endLine: 1,
          endColumn: 1
        }
      }
    }
    return signal?.aborted ? [] : pythonModuleFallback ? [pythonModuleFallback] : []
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
    return [{ ...resolved, line: 1, column: 1, endLine: 1, endColumn: 1 }]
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
  const sites = await params.findDefs(grammarId, fileData.content, langImport.importedName)
  if (sites.length > 0) {
    return sites.map((site) => ({ ...resolved, ...site }))
  }
  return []
}

function isPythonSubmodulePath(relPath: string, name: string): boolean {
  return (
    relPath === `${name}.py` ||
    relPath.endsWith(`/${name}.py`) ||
    relPath === `${name}/__init__.py` ||
    relPath.endsWith(`/${name}/__init__.py`)
  )
}
