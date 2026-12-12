import { createTimedLruCache, mapWithBoundedConcurrency } from './definition-candidate-ranking'
import { joinWorktreePath, normalizePosixUnderRoot } from './import-candidate-paths'
import { listGoPackageSiblingFiles } from './language-import-resolvers'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import type { DefinitionSearchHost, SymbolDefinitionTarget } from './symbol-definition-resolver'
import { MAX_PARSE_BYTES, type SymbolDefinitionSite } from './tree-sitter-runtime'

const MAX_JAVA_SIBLINGS = 16
const SIBLING_READ_CONCURRENCY = 6
const javaDirCache = createTimedLruCache<readonly string[]>(64, 15_000)

export function clearJavaSiblingDirCache(): void {
  javaDirCache.clear()
}

export function extractGoPackageName(sourceText: string): string | null {
  const withoutComments = sourceText.slice(0, 4096).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')
  const match = /^\s*package\s+([A-Za-z_][A-Za-z0-9_]*)\b/m.exec(withoutComments)
  return match ? match[1] : null
}

/** Extracts the `package com.acme.app;` declaration from a Java source file (comment-safe). */
export function extractJavaPackageName(sourceText: string): string | null {
  const head = sourceText.slice(0, 4096).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')
  const match = /^\s*package\s+([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*;/m.exec(head)
  return match ? match[1] : null
}

/** Lists same-package sibling `.java` files (cached, prioritizing `<SymbolName>.java` and impl before tests). */
export async function listJavaPackageSiblingFiles(
  worktreePath: string,
  currentRelativePath: string,
  symbolName: string,
  listDir: (dirPath: string) => Promise<readonly { name: string; isDirectory: boolean }[]>,
  cacheScopeKey = 'local'
): Promise<{ filePath: string; relativePath: string }[]> {
  const normCur = normalizePosixUnderRoot(currentRelativePath)
  if (!normCur) {
    return []
  }
  const lastSlash = normCur.lastIndexOf('/')
  const dirRel = lastSlash === -1 ? '' : normCur.slice(0, lastSlash)
  const curName = lastSlash === -1 ? normCur : normCur.slice(lastSlash + 1)
  const dirAbs = dirRel ? joinWorktreePath(worktreePath, dirRel) : worktreePath
  const cacheKey = `${cacheScopeKey}\0${dirAbs}`

  let allJavaNames = javaDirCache.get(cacheKey)
  if (!allJavaNames) {
    let entries: readonly { name: string; isDirectory: boolean }[]
    try {
      entries = await listDir(dirAbs)
    } catch {
      return []
    }
    allJavaNames = entries
      .filter(
        (e) =>
          !e.isDirectory &&
          e.name.endsWith('.java') &&
          !e.name.includes('/') &&
          !e.name.includes('\\') &&
          !e.name.includes('\0') &&
          e.name !== '..'
      )
      .map((e) => e.name)
    javaDirCache.set(cacheKey, allJavaNames)
  }

  const symLower = symbolName.toLowerCase()
  const scoreName = (name: string): number => {
    const stem = name.slice(0, -5)
    if (stem === symbolName) {
      return 100
    }
    const testPenalty = /Test\.java$/i.test(name) ? -50 : 0
    const tokenBonus = stem.toLowerCase().includes(symLower) ? 25 : 0
    return tokenBonus + testPenalty
  }

  return allJavaNames
    .filter((name) => name !== curName)
    .sort((a, b) => scoreName(b) - scoreName(a) || a.localeCompare(b))
    .slice(0, MAX_JAVA_SIBLINGS)
    .map((name) => {
      const relativePath = dirRel ? `${dirRel}/${name}` : name
      return { filePath: joinWorktreePath(worktreePath, relativePath), relativePath }
    })
}

/** Resolves same-package Go (`.go`) or Java (`.java`) sibling definitions without ripgrep. */
export async function resolvePackageSiblingDefinitions(params: {
  family: 'go' | 'java'
  passive?: boolean
  worktreePath: string
  relativePath: string
  sourceText: string
  symbolName: string
  cacheScopeKey: string
  signal?: AbortSignal
  host: DefinitionSearchHost
  findDefs: (
    grammarId: TreeSitterGrammarId,
    sourceText: string,
    symbolName: string
  ) => Promise<SymbolDefinitionSite[]>
}): Promise<SymbolDefinitionTarget[]> {
  const {
    family,
    worktreePath,
    relativePath,
    sourceText,
    symbolName,
    cacheScopeKey,
    signal,
    host
  } = params
  if (!host.listDir) {
    return []
  }
  const extractPkg = family === 'go' ? extractGoPackageName : extractJavaPackageName
  const callerPackage = extractPkg(sourceText)
  const candidates =
    family === 'go'
      ? await listGoPackageSiblingFiles(
          worktreePath,
          relativePath,
          symbolName,
          host.listDir,
          cacheScopeKey
        )
      : await listJavaPackageSiblingFiles(
          worktreePath,
          relativePath,
          symbolName,
          host.listDir,
          cacheScopeKey
        )
  // On hover, only try a likely filename. Explicit navigation can scan the package.
  const siblings = params.passive
    ? candidates
        .filter(({ relativePath: path }) => {
          const stem = path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.'))
          return family === 'java'
            ? stem === symbolName
            : stem.length > 0 && symbolName.toLowerCase().includes(stem.toLowerCase())
        })
        .slice(0, 1)
    : candidates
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
        const siblingPackage = extractPkg(fileData.content)
        if (family === 'java') {
          if (siblingPackage !== callerPackage) {
            return []
          }
        } else if (callerPackage && siblingPackage && siblingPackage !== callerPackage) {
          return []
        }
        const sites = await params.findDefs(family, fileData.content, symbolName)
        return sites.map((site) => ({ ...sibling, ...site }))
      }
    )
    const batchHits = perSibling.flat()
    if (batchHits.length > 0) {
      return batchHits
    }
  }
  return []
}
