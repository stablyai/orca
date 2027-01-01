import { normalizeRelativePath } from '#shared/file-access/cross-platform-path'
import { PATH_EXISTENCE_BATCH_MAX } from '#shared/file-access/path-existence-batch'
import {
  createTimedLruCache,
  foldNameSeparators,
  mapWithBoundedConcurrency
} from './definition-candidate-ranking'
import { matchesGoPackageQualifier, type GoPackageQualifier } from './go-package-qualifier'
import { joinWorktreePath, normalizePosixUnderRoot } from './import-candidate-paths'
import { listGoPackageSiblingFiles } from './language-import-resolvers'
import type { TreeSitterGrammarId } from './language-grammar-registry'
import type {
  DefinitionSearchHost,
  ResolveDefinitionRequest,
  SymbolDefinitionTarget
} from './symbol-definition-resolver'
import { MAX_PARSE_BYTES, type SymbolDefinitionSite } from './tree-sitter-runtime'

const MAX_JAVA_SIBLINGS = 16
const SIBLING_READ_CONCURRENCY = 6
const javaDirCache = createTimedLruCache<readonly string[]>(64, 15_000)

export function clearJavaSiblingDirCache(): void {
  javaDirCache.clear()
}

const PACKAGE_HEADER_WINDOW = 4096
// Caps the leading-comment skip so a huge or unterminated comment never scans the whole file.
const MAX_LEADING_COMMENT_CHARS = 64 * 1024

const LEADING_WHITESPACE = /\s+/y

function packageDeclarationWindow(sourceText: string): string {
  const header = sourceText.slice(0, MAX_LEADING_COMMENT_CHARS)
  let index = 0
  while (index < header.length) {
    LEADING_WHITESPACE.lastIndex = index
    if (LEADING_WHITESPACE.test(header)) {
      index = LEADING_WHITESPACE.lastIndex
      continue
    }
    if (header.startsWith('//', index)) {
      const newline = header.indexOf('\n', index + 2)
      if (newline === -1) {
        return ''
      }
      index = newline + 1
      continue
    }
    if (header.startsWith('/*', index)) {
      const close = header.indexOf('*/', index + 2)
      if (close === -1) {
        return ''
      }
      index = close + 2
      continue
    }
    break
  }
  return sourceText
    .slice(index, index + PACKAGE_HEADER_WINDOW)
    .replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')
}

/** Every file can, unless the symbol is qualified by an imported package that the file is not part of. */
export function canDeclareInGoPackage(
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

export function directoryOf(relativePath: string): string {
  return relativePath.slice(0, Math.max(relativePath.lastIndexOf('/'), 0))
}

/** Use a root module only if no workspace or nested module can change what the import means. */
export async function narrowGoPackageDefinitions(
  request: ResolveDefinitionRequest,
  host: DefinitionSearchHost,
  importPath: string,
  targets: SymbolDefinitionTarget[]
): Promise<SymbolDefinitionTarget[]> {
  const directories = new Set(targets.map((target) => directoryOf(target.relativePath)))
  if (directories.size < 2) {
    return targets
  }
  directories.add(directoryOf(normalizeRelativePath(request.relativePath, request.worktreePath)))
  const markers = new Set(['go.mod', 'go.work'])
  for (let directory of directories) {
    if (directory && normalizePosixUnderRoot(directory) !== directory) {
      return targets
    }
    while (directory && !markers.has(`${directory}/go.mod`)) {
      markers.add(`${directory}/go.mod`)
      markers.add(`${directory}/go.work`)
      if (markers.size > PATH_EXISTENCE_BATCH_MAX) {
        return targets
      }
      directory = directoryOf(directory)
    }
  }
  const paths = Array.from(markers, (path) => joinWorktreePath(request.worktreePath, path))
  const found = await host.pathsExist(paths, { codedAbsenceOnly: true })
  if (
    request.signal?.aborted ||
    found.length !== paths.length ||
    !found[0] ||
    found.slice(1).some(Boolean)
  ) {
    return targets
  }
  const file = await host.readFile(paths[0])
  if (!file || file.isBinary || file.content.length > MAX_PARSE_BYTES) {
    return targets
  }
  const modulePath = /^[ \t]*module[ \t]+("?)([^\s"\\]+?)\1[ \t]*(?:\/\/.*)?$/m.exec(
    file.content
  )?.[2]
  if (!modulePath) {
    return targets
  }
  const local = targets.filter((target) => {
    const dir = directoryOf(target.relativePath)
    return importPath === (dir ? `${modulePath}/${dir}` : modulePath)
  })
  return local.length ? local : targets
}

function extractGoPackageName(sourceText: string): string | null {
  const match = /^\s*package\s+([A-Za-z_][A-Za-z0-9_]*)\b/m.exec(
    packageDeclarationWindow(sourceText)
  )
  return match ? match[1] : null
}

/** Java identifiers allow Unicode letters plus `$` and `_`. */
export const JAVA_IDENTIFIER_PATTERN = String.raw`[$_\p{XID_Start}][$\p{XID_Continue}]*`

const JAVA_PACKAGE_DECLARATION = new RegExp(
  String.raw`^\s*package\s+(${JAVA_IDENTIFIER_PATTERN}(?:\.${JAVA_IDENTIFIER_PATTERN})*)\s*;`,
  'mu'
)

/** Extracts the `package com.acme.app;` declaration from a Java source file (comment-safe). */
export function extractJavaPackageName(sourceText: string): string | null {
  const match = JAVA_PACKAGE_DECLARATION.exec(packageDeclarationWindow(sourceText))
  return match ? match[1] : null
}

type JavaDirLister = (dirPath: string) => Promise<readonly { name: string; isDirectory: boolean }[]>
type PackageSiblingFile = { filePath: string; relativePath: string }

/** Lists a directory's `.java` file names through the shared cache; null when listing fails. */
async function readCachedJavaNames(
  dirAbs: string,
  cacheKey: string,
  listDir: JavaDirLister
): Promise<readonly string[] | null> {
  const cached = javaDirCache.get(cacheKey)
  if (cached) {
    return cached
  }
  let entries: readonly { name: string; isDirectory: boolean }[]
  try {
    entries = await listDir(dirAbs)
  } catch {
    return null
  }
  const javaNames = entries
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
  javaDirCache.set(cacheKey, javaNames)
  return javaNames
}

/** Lists same-package sibling `.java` files (cached, prioritizing `<SymbolName>.java` and impl before tests). */
async function listJavaPackageSiblingFiles(
  worktreePath: string,
  currentRelativePath: string,
  symbolName: string,
  listDir: JavaDirLister,
  cacheScopeKey = 'local'
): Promise<PackageSiblingFile[]> {
  const normCur = normalizePosixUnderRoot(currentRelativePath)
  if (!normCur) {
    return []
  }
  const lastSlash = normCur.lastIndexOf('/')
  const dirRel = lastSlash === -1 ? '' : normCur.slice(0, lastSlash)
  const curName = lastSlash === -1 ? normCur : normCur.slice(lastSlash + 1)
  const dirAbs = dirRel ? joinWorktreePath(worktreePath, dirRel) : worktreePath
  const allJavaNames = await readCachedJavaNames(dirAbs, `${cacheScopeKey}\0${dirAbs}`, listDir)
  if (!allJavaNames) {
    return []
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

/**
 * Finds `<symbolName>.java` in the `src/main/java` twin of a test file's package directory.
 * Java keeps a top-level type in `<Type>.java`, so only that one file is a candidate.
 */
async function findJavaMainSourceTypeFile(
  worktreePath: string,
  currentRelativePath: string,
  symbolName: string,
  listDir: JavaDirLister,
  cacheScopeKey = 'local'
): Promise<PackageSiblingFile | null> {
  const normCur = normalizePosixUnderRoot(currentRelativePath)
  const dirRel = normCur ? normCur.slice(0, Math.max(normCur.lastIndexOf('/'), 0)) : ''
  const mainDir = dirRel.replace(/^(.*\/)?src\/test\/java(?=\/|$)/, '$1src/main/java')
  if (mainDir === dirRel) {
    return null
  }
  const dirAbs = joinWorktreePath(worktreePath, mainDir)
  const cacheKey = `${cacheScopeKey}\0${dirAbs}`
  // A test package often has no main twin; remember the miss under its own key so a failed
  // listing never poisons the shared listing that files inside that main directory use.
  const missKey = `${cacheKey}\0missing`
  if (javaDirCache.get(missKey)) {
    return null
  }
  const javaNames = await readCachedJavaNames(dirAbs, cacheKey, listDir)
  if (!javaNames) {
    javaDirCache.set(missKey, [])
    return null
  }
  const fileName = `${symbolName}.java`
  if (!javaNames.includes(fileName)) {
    return null
  }
  const relativePath = `${mainDir}/${fileName}`
  return { filePath: joinWorktreePath(worktreePath, relativePath), relativePath }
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
  // On hover, only try the likeliest filenames. Explicit navigation can scan the package.
  const findInSiblings = async (
    candidates: readonly PackageSiblingFile[]
  ): Promise<SymbolDefinitionTarget[]> => {
    const siblings = params.passive
      ? candidates
          .filter(({ relativePath: path }) => {
            const stem = path.slice(path.lastIndexOf('/') + 1, path.lastIndexOf('.'))
            if (family === 'java') {
              return stem === symbolName
            }
            return (
              stem.length > 0 &&
              (symbolName.toLowerCase().includes(stem.toLowerCase()) ||
                foldNameSeparators(stem) === foldNameSeparators(symbolName))
            )
          })
          .slice(0, family === 'go' ? 2 : 1)
      : candidates
    if (signal?.aborted || siblings.length === 0) {
      return []
    }
    // Hover reads its second candidate only when the first does not declare the symbol.
    const batchSize = params.passive ? 1 : SIBLING_READ_CONCURRENCY
    for (let offset = 0; offset < siblings.length; offset += batchSize) {
      if (signal?.aborted) {
        return []
      }
      const batch = siblings.slice(offset, offset + batchSize)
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
  if (family === 'go') {
    return findInSiblings(
      await listGoPackageSiblingFiles(
        worktreePath,
        relativePath,
        symbolName,
        host.listDir,
        cacheScopeKey
      )
    )
  }
  const ownHits = await findInSiblings(
    await listJavaPackageSiblingFiles(
      worktreePath,
      relativePath,
      symbolName,
      host.listDir,
      cacheScopeKey
    )
  )
  if (ownHits.length > 0 || signal?.aborted) {
    return ownHits
  }
  // A test's own package directory wins; its src/main/java twin is only a fallback for the class.
  const mainSourceTypeFile = await findJavaMainSourceTypeFile(
    worktreePath,
    relativePath,
    symbolName,
    host.listDir,
    cacheScopeKey
  )
  return mainSourceTypeFile ? findInSiblings([mainSourceTypeFile]) : []
}
