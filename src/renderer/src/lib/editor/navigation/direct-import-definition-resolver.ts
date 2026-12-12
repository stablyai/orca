import { resolveThroughBarrelReexports } from './barrel-reexport-resolver'
import { mapWithBoundedConcurrency } from './definition-candidate-ranking'
import { joinWorktreePath, resolveFirstExistingCandidatePaths } from './import-candidate-paths'
import { findLocalSymbolImport, resolveImportTargetPath } from './import-path-resolver'
import {
  resolveGrammarForFile,
  type LanguageFamilyId,
  type TreeSitterGrammarId
} from './language-grammar-registry'
import {
  findPhpLocalSymbolImport,
  findRustLocalSymbolImport,
  listGoPackageSiblingFiles
} from './language-import-resolvers'
import type { DefinitionSearchHost, SymbolDefinitionTarget } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES, type SymbolDefinitionSite } from './tree-sitter-runtime'

export type ResolveDirectImportParams = {
  worktreePath: string
  relativePath: string
  sourceText: string
  symbolName: string
  family: LanguageFamilyId
  cacheScopeKey: string
  signal?: AbortSignal
  host: DefinitionSearchHost
  findDefs: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
  ) => Promise<SymbolDefinitionSite[]>
  findDefault: (
    grammarId: TreeSitterGrammarId,
    sourceText: string
  ) => Promise<SymbolDefinitionSite[]>
}

const SIBLING_READ_CONCURRENCY = 6
const MAX_PHP_REQUIRE_FILES = 6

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
    cacheScopeKey,
    signal,
    host
  } = params
  const allowAliasImports = family === 'ecmascript'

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
  const localImport = findLocalSymbolImport(sourceText, symbolName, family, {
    allowNonRelative: allowAliasImports
  })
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
        const sites = localImport.isDefault
          ? await params.findDefault(targetGrammar.id, fileData.content)
          : await params.findDefs(targetGrammar.id, fileData.content, localImport.importedName)
        if (signal?.aborted) {
          return []
        }
        if (sites.length > 0) {
          return sites.map((site) => ({ ...resolvedImport, ...site }))
        }
        if (family === 'ecmascript') {
          const barrelHits = await resolveThroughBarrelReexports({
            startFilePath: resolvedImport.filePath,
            startRelativePath: resolvedImport.relativePath,
            startContent: fileData.content,
            symbolName: localImport.isDefault ? 'default' : localImport.importedName,
            resolveSpecifier: resolveSpecifierFrom,
            readFile: host.readFile,
            findDefinitions: params.findDefs,
            findDefaultExport: params.findDefault,
            signal
          })
          if (barrelHits.length > 0) {
            return barrelHits
          }
        }
      }
    }
  }

  // 2. Rust (`use crate::`/`super::`/`self::`/`mod`) & PHP (`use Ns\Class` PSR-4 / `require_once`).
  if (family === 'rust' || family === 'php') {
    const langImport =
      family === 'rust'
        ? findRustLocalSymbolImport(sourceText, relativePath, symbolName)
        : await findPhpLocalSymbolImport(
            worktreePath,
            relativePath,
            sourceText,
            symbolName,
            host.readFile,
            cacheScopeKey
          )
    if (signal?.aborted || !langImport) {
      return []
    }
    if (langImport.searchAllExisting) {
      const absList = langImport.candidates.map((rel) => joinWorktreePath(worktreePath, rel))
      const flags = await host.pathsExist(absList).catch(() => [])
      let checked = 0
      for (let i = 0; i < flags.length && checked < MAX_PHP_REQUIRE_FILES; i += 1) {
        if (!flags[i] || signal?.aborted) {
          continue
        }
        checked += 1
        const filePath = absList[i]
        const relPath = langImport.candidates[i]
        const fileData = await host.readFile(filePath).catch(() => null)
        if (!fileData || fileData.isBinary || fileData.content.length > MAX_PARSE_BYTES) {
          continue
        }
        const sites = await params.findDefs('php', fileData.content, langImport.importedName)
        if (sites.length > 0) {
          return sites.map((site) => ({ filePath, relativePath: relPath, ...site }))
        }
      }
      return []
    }
    const resolved = await resolveFirstExistingCandidatePaths(
      worktreePath,
      langImport.candidates,
      host.pathsExist,
      host.readFile
    )
    if (signal?.aborted || !resolved) {
      return []
    }
    const targetGrammar = resolveGrammarForFile(resolved.relativePath)
    if (!targetGrammar) {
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
    const sites = await params.findDefs(targetGrammar.id, fileData.content, langImport.importedName)
    if (sites.length > 0) {
      return sites.map((site) => ({ ...resolved, ...site }))
    }
    // Only direct module declarations (`mod foo;`) jump to line 1; `use` re-exports fall through to ripgrep.
    if (langImport.isModuleTarget) {
      return [{ ...resolved, line: 1, column: 1, endLine: 1, endColumn: 1 }]
    }
    return []
  }

  // 3. Go same-package sibling `.go` files in the current directory (zero ripgrep; enables instant Go Hover!).
  if (family === 'go' && host.listDir) {
    const callerGoPackage = extractGoPackageName(sourceText)
    const siblings = await listGoPackageSiblingFiles(
      worktreePath,
      relativePath,
      symbolName,
      host.listDir,
      cacheScopeKey
    )
    if (signal?.aborted || siblings.length === 0) {
      return []
    }
    for (let offset = 0; offset < siblings.length; offset += SIBLING_READ_CONCURRENCY) {
      if (signal?.aborted) {
        return []
      }
      const batch = siblings.slice(offset, offset + SIBLING_READ_CONCURRENCY)
      const perSibling = await mapWithBoundedConcurrency(
        batch,
        SIBLING_READ_CONCURRENCY,
        async (sibling): Promise<SymbolDefinitionTarget[]> => {
          if (signal?.aborted) {
            return []
          }
          const fileData = await host.readFile(sibling.filePath).catch(() => null)
          if (
            !fileData ||
            fileData.isBinary ||
            fileData.content.length > MAX_PARSE_BYTES ||
            signal?.aborted
          ) {
            return []
          }
          if (callerGoPackage) {
            const siblingPackage = extractGoPackageName(fileData.content)
            if (siblingPackage && siblingPackage !== callerGoPackage) {
              return []
            }
          }
          const sites = await params.findDefs('go', fileData.content, symbolName)
          return sites.map((site) => ({ ...sibling, ...site }))
        }
      )
      const batchHits = perSibling.flat()
      if (batchHits.length > 0) {
        return batchHits
      }
    }
  }

  return []
}

function extractGoPackageName(sourceText: string): string | null {
  const withoutComments = sourceText
    .slice(0, 4096)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
  const match = /^\s*package\s+([A-Za-z_][A-Za-z0-9_]*)\b/m.exec(withoutComments)
  return match ? match[1] : null
}
