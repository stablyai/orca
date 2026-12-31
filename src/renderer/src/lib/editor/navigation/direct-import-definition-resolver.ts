import { resolveThroughBarrelReexports } from './barrel-reexport-resolver'
import {
  buildRelativeImportCandidates,
  isModuleFileExactlyOnDisk,
  isModuleFilePath,
  joinWorktreePath,
  PYTHON_PACKAGE_INIT_PATH,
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
import { findLanguageImportMatch, pythonPackageImportsName } from './language-import-match'
import { importCandidates, type LanguageImportMatch } from './language-import-resolvers'
import { findPythonReexportAlias, scanSameFileDefinitions } from './navigation-worker-client'
import { resolvePackageSiblingDefinitions } from './package-sibling-resolver'
import { withLineContent } from './parsed-source-lines'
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
  preferJavaEnum?: boolean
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
  const followPythonReexport =
    !params.passive && pythonReexportDepth < MAX_PYTHON_REEXPORT_DEPTH
      ? (reexport: ResolveDirectImportParams) =>
          resolveDirectImportDefinitions(reexport, pythonReexportDepth + 1)
      : null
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
    if (
      family === 'python' &&
      !params.passive &&
      resolvedImport &&
      /(?:^|\/)__init__\.pyi$/.test(resolvedImport.relativePath)
    ) {
      const { importedName } = localImport
      const pythonSubmoduleCandidates = buildRelativeImportCandidates(
        resolvedImport.relativePath,
        `.${importedName}`,
        'python'
      ).filter((path) => /\.pyi?$/.test(path))
      return resolvePythonFromImport(
        { candidates: [resolvedImport.relativePath], importedName, pythonSubmoduleCandidates },
        params,
        followPythonReexport
      )
    }
    const targetGrammar = resolvedImport ? resolveGrammarForFile(resolvedImport.relativePath) : null
    let targetContent: string | null = null
    let moduleImports: string | null = null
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
          let sites: SymbolDefinitionSite[]
          if (family === 'python' && PYTHON_PACKAGE_INIT_PATH.test(resolvedImport.relativePath)) {
            const scan = await scanPythonModule(targetContent, localImport.importedName)
            moduleImports = scan.importStatementsText
            sites = withLineContent(scan.sites, targetContent)
          } else {
            sites = await params.findDefs(targetGrammar.id, targetContent, localImport.importedName)
          }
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
      (!resolvedImport || PYTHON_PACKAGE_INIT_PATH.test(resolvedImport.relativePath)) &&
      !(
        targetContent &&
        resolvedImport &&
        pythonPackageImportsName(
          targetContent,
          localImport.importedName,
          resolvedImport.relativePath,
          moduleImports
        )
      )
    ) {
      const subSpecifier = localImport.specifier.endsWith('.')
        ? `${localImport.specifier}${localImport.importedName}`
        : `${localImport.specifier}.${localImport.importedName}`
      const pythonSubmoduleCandidates = buildRelativeImportCandidates(
        relativePath,
        subSpecifier,
        'python'
      ).filter((path) => /\.pyi?$/.test(path))
      const submodules = await resolvePythonFromImport(
        { candidates: [], importedName: localImport.importedName, pythonSubmoduleCandidates },
        params,
        null
      )
      if (signal?.aborted || submodules.length > 0) {
        return submodules
      }
    }
  }

  // 2. Language-specific local imports: Rust, PHP, Python absolute packages, Java imports, and C/C++ headers/siblings.
  const langImport = await findLanguageImportMatch({
    family,
    passive: params.passive,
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
    const { pythonSubmoduleCandidates } = langImport
    // Hover only needs declarations in the parent, or the module itself when asked, never a re-export walk.
    const langHits =
      pythonSubmoduleCandidates && (!params.passive || params.includePythonModules)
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
      return params.preferJavaEnum
        ? preferImportedJavaEnum(siblingHits, langImport, params)
        : siblingHits
    }
  }

  if (!params.passive && langImport?.isWildcard) {
    return resolveLanguageImportCandidates(langImport, params)
  }

  return []
}

async function preferImportedJavaEnum(
  siblings: SymbolDefinitionTarget[],
  langImport: LanguageImportMatch | null,
  params: ResolveDirectImportParams
): Promise<SymbolDefinitionTarget[]> {
  if (params.signal?.aborted || params.passive || !langImport?.isWildcard) {
    return siblings
  }
  const constants = siblings.filter((hit) => hit.javaEnumOwner)
  if (constants.length) {
    return constants
  }
  const hits = await resolveLanguageImportCandidates(langImport, params)
  return hits[0]?.javaEnumOwner ? hits : siblings
}

async function resolveLanguageImportCandidates(
  langImport: LanguageImportMatch,
  params: ResolveDirectImportParams
): Promise<SymbolDefinitionTarget[]> {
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
    let fallback: SymbolDefinitionTarget[] | undefined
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
        const targets = sites.map((site) => ({ filePath, relativePath: relPath, ...site }))
        if (!params.preferJavaEnum || sites[0].javaEnumOwner) {
          return targets
        }
        fallback ??= targets
      }
    }
    return fallback ?? []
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
  const { sites } = await scanPythonModule(data.content, alias.importedName)
  return signal?.aborted
    ? []
    : withLineContent(sites, data.content).map((site) => ({ ...target, ...site }))
}

// A nested function or class method does not bind a name on the module.
function scanPythonModule(content: string, name: string) {
  return scanSameFileDefinitions('python', content, name, 1, 1, { moduleScopeOnly: true })
}
