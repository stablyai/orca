import { createTimedLruCache, foldNameSeparators } from './definition-candidate-ranking'
import type { LanguageFamilyId } from './language-grammar-registry'
import { MAX_PASSIVE_PROBES } from './import-path-resolver'
import {
  isModuleFilePath,
  joinWorktreePath,
  normalizePosixUnderRoot
} from './import-candidate-paths'
import { clearComposerPsr4Cache as clearPhpComposerCache } from './php-composer-resolver'
import { stripScriptComments } from '../../../../../shared/text/script-comment-stripping'

export {
  buildPhpPsr4Candidates,
  findPhpLocalSymbolImport,
  loadWorktreeComposerPsr4,
  parseComposerPsr4Json,
  type ComposerPsr4Rule
} from './php-composer-resolver'

export type LanguageImportMatch = {
  /** Relative worktree candidate paths to test with `pathsExist`, ordered by precedence. */
  candidates: string[]
  /** Symbol name to locate inside the resolved file. */
  importedName: string
  /**
   * True when the module file itself is the target (`mod foo;`, Rust `{self}` imports), so line 1 is valid and
   * the module's own file wins over any same-named item inside it.
   */
  isModuleTarget?: boolean
  /** True when multiple distinct existing files should be searched (PHP `require_once` lists, Rust `{self}` imports). */
  searchAllExisting?: boolean
  /** Python submodules are module targets, not containers to search for the imported name. */
  pythonSubmoduleCandidates?: string[]
  /** True for wildcard imports (`import q.*;`) that have lower precedence than same-package siblings. */
  isWildcard?: boolean
}

const MAX_LANGUAGE_CANDIDATES = 32
const MAX_GO_SIBLINGS = 24
const goDirCache = createTimedLruCache<readonly string[]>(64, 15_000)

export function clearComposerPsr4Cache(): void {
  clearPhpComposerCache()
  goDirCache.clear()
}

const RUST_USE_PATTERN =
  /^[^\S\r\n]*(?:pub(?:\([^)\r\n]{0,64}\))?\s+)?use\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)(?:::\{([^;]{0,1024})\}|\s+as\s+([A-Za-z_]\w*))?\s*;/gm
const RUST_NESTED_USE_GROUP = /^((?:[A-Za-z_]\w*::)*)\{([\s\S]*)\}$/
const RUST_MOD_PATTERN = /^[^\S\r\n]*(?:pub(?:\([^)\r\n]{0,64}\))?\s+)?mod\s+([A-Za-z_]\w*)\s*;/gm

const RUST_PATH_KEYWORDS: ReadonlySet<string> = new Set(['crate', 'super', 'self'])

type RustUseLeaf = { prefix: readonly string[]; item: string }

/** Flattens a (possibly nested) use-tree brace body into leaf items, each with its enclosing group path. */
function flattenRustUseGroup(prefix: readonly string[], body: string, out: RustUseLeaf[]): void {
  let depth = 0
  let start = 0
  for (let i = 0; i <= body.length; i += 1) {
    const ch = body[i]
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
    } else if (i === body.length || (ch === ',' && depth === 0)) {
      const item = body.slice(start, i).trim()
      start = i + 1
      const nested = RUST_NESTED_USE_GROUP.exec(item)
      if (nested) {
        flattenRustUseGroup([...prefix, ...nested[1].split('::').filter(Boolean)], nested[2], out)
      } else if (item) {
        out.push({ prefix, item })
      }
    }
  }
}

/**
 * Resolves Rust `use crate::...` / `use super::...` / `use self::...` / `mod foo;` imports for `symbolName`.
 * `importText` is the file's real `use` / `mod` / macro statements from the syntax tree, or the raw source without a parse.
 */
export function findRustLocalSymbolImport(
  importText: string,
  currentRelativePath: string,
  symbolName: string
): LanguageImportMatch | null {
  // Modules and functions live in separate Rust namespaces, so a `{self}` module import yields to any
  // same-named item imported elsewhere in the file.
  let selfModuleMatch: LanguageImportMatch | null = null
  const declaredModules = new Set(
    Array.from(importText.matchAll(RUST_MOD_PATTERN), (match) => match[1])
  )
  for (const match of importText.matchAll(RUST_USE_PATTERN)) {
    const root = match[1].split('::', 1)[0]
    const isBareModulePath = declaredModules.has(root)
    // Without a `mod` declaration, a bare first segment names an external crate.
    if (!isBareModulePath && !RUST_PATH_KEYWORDS.has(root)) {
      continue
    }
    const basePath = isBareModulePath ? `self::${match[1]}` : match[1]
    const braceList = match[2]
    const alias = match[3]
    if (braceList !== undefined) {
      // rustfmt merges imports into nested trees: `use crate::net::{frame::{self, Frame}, Conn};`.
      const leaves: RustUseLeaf[] = []
      // Why: a `{` or `,` inside a comment must not shift group depth or split items.
      flattenRustUseGroup([], stripScriptComments(braceList, false), leaves)
      for (const { prefix, item } of leaves) {
        const groupPath = [basePath, ...prefix].join('::')
        const aliasParts = /^([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*)\s+as\s+([A-Za-z_]\w*)$/.exec(item)
        const itemPath = aliasParts ? aliasParts[1] : item
        if (itemPath === 'self') {
          const moduleSegments = groupPath.split('::')
          const moduleName = moduleSegments.at(-1)
          if (moduleName && (aliasParts?.[2] ?? moduleName) === symbolName) {
            const candidates = buildRustModuleCandidates(currentRelativePath, moduleSegments, {
              childModuleFirst: true
            })
            if (candidates.length > 0) {
              selfModuleMatch ??= {
                candidates,
                importedName: moduleName,
                searchAllExisting: true,
                isModuleTarget: true
              }
            }
          }
          continue
        }
        const localName = aliasParts ? aliasParts[2] : itemPath.split('::').at(-1)
        if (localName === symbolName) {
          const fullSegments = `${groupPath}::${itemPath}`.split('::')
          const importedName = itemPath.split('::').at(-1) ?? symbolName
          const candidates = buildRustModuleCandidates(currentRelativePath, fullSegments)
          if (candidates.length > 0) {
            return { candidates, importedName }
          }
        }
      }
      continue
    }

    const segments = basePath.split('::')
    const tail = segments.at(-1)
    if ((alias ?? tail) === symbolName && tail) {
      // `use module as m;` binds the module itself; `use module::Item` binds an item inside it.
      const isModuleTarget = isBareModulePath && match[1] === root
      const candidates = buildRustModuleCandidates(currentRelativePath, segments, {
        childModuleOnly: isModuleTarget
      })
      if (candidates.length > 0) {
        return { candidates, importedName: tail, isModuleTarget }
      }
    }
  }

  if (declaredModules.has(symbolName)) {
    const candidates = buildRustModuleCandidates(currentRelativePath, ['self', symbolName], {
      childModuleOnly: true
    })
    if (candidates.length > 0) {
      return { candidates, importedName: symbolName, isModuleTarget: true }
    }
  }
  return selfModuleMatch
}

/** Converts Rust path segments (`['crate', 'net', 'frame', 'parse']`) into candidate `.rs` paths. */
export function buildRustModuleCandidates(
  currentRelativePath: string,
  segments: readonly string[],
  options?: { childModuleOnly?: boolean; childModuleFirst?: boolean }
): string[] {
  if (segments.length < 2) {
    return []
  }
  const normCur = currentRelativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const curDirParts = normCur.split('/').slice(0, -1)
  const fileName = normCur.split('/').at(-1) ?? ''
  const isModEntry = fileName === 'mod.rs' || fileName === 'lib.rs' || fileName === 'main.rs'
  const stem = fileName.replace(/\.rs$/i, '')

  let baseParts: string[]
  let idx = 1
  if (segments[0] === 'crate') {
    const srcIdx = curDirParts.lastIndexOf('src')
    baseParts = srcIdx !== -1 ? curDirParts.slice(0, srcIdx + 1) : ['src']
  } else if (segments[0] === 'self') {
    baseParts = isModEntry ? [...curDirParts] : [...curDirParts, stem]
  } else if (segments[0] === 'super') {
    baseParts = isModEntry ? curDirParts.slice(0, -1) : [...curDirParts]
    while (idx < segments.length && segments[idx] === 'super') {
      if (baseParts.length === 0) {
        return []
      }
      baseParts.pop()
      idx += 1
    }
  } else {
    return []
  }

  const tailParts = segments.slice(idx)
  if (tailParts.length === 0) {
    return []
  }
  const candidates: string[] = []
  const seen = new Set<string>()
  const addFile = (raw: string): void => {
    const norm = normalizePosixUnderRoot(raw)
    if (norm && !seen.has(norm) && candidates.length < MAX_LANGUAGE_CANDIDATES) {
      seen.add(norm)
      candidates.push(norm)
    }
  }
  const addModule = (parts: readonly string[]): void => {
    const raw = parts.join('/')
    if (raw) {
      addFile(`${raw}.rs`)
      addFile(`${raw}/mod.rs`)
    }
  }

  const childModuleParts = [...baseParts, ...tailParts]
  if (options?.childModuleOnly || options?.childModuleFirst) {
    addModule(childModuleParts)
  }
  if (options?.childModuleOnly) {
    return candidates
  }
  if (tailParts.length >= 2) {
    addModule([...baseParts, ...tailParts.slice(0, -1)])
  } else {
    if (segments[0] === 'crate' || baseParts.at(-1) === 'src') {
      addFile([...baseParts, 'lib.rs'].join('/'))
      addFile([...baseParts, 'main.rs'].join('/'))
    }
    if (segments[0] === 'super' && baseParts.length > 0) {
      addModule(baseParts)
    }
  }
  addModule(childModuleParts)
  return candidates
}

/** Lists same-package sibling `.go` files (cached, root-validated, prioritized by symbol tokens & impl before `_test.go`). */
export async function listGoPackageSiblingFiles(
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

  let allGoNames = goDirCache.get(cacheKey)
  if (!allGoNames) {
    let entries: readonly { name: string; isDirectory: boolean }[]
    try {
      entries = await listDir(dirAbs)
    } catch {
      // Do not cache transient host/read failures as an empty directory.
      return []
    }
    allGoNames = entries
      .filter(
        (e) =>
          !e.isDirectory &&
          e.name.endsWith('.go') &&
          !e.name.includes('/') &&
          !e.name.includes('\\') &&
          !e.name.includes('\0') &&
          e.name !== '..'
      )
      .map((e) => e.name)
    goDirCache.set(cacheKey, allGoNames)
  }

  const symLower = symbolName.toLowerCase()
  const symFolded = foldNameSeparators(symbolName)
  const scoreName = (name: string): number => {
    const stem = name.slice(0, -3).toLowerCase()
    const testPenalty = name.endsWith('_test.go') ? -50 : 0
    const partialBonus = symLower.includes(stem) || stem.includes(symLower) ? 25 : 0
    return (foldNameSeparators(stem) === symFolded ? 100 : partialBonus) + testPenalty
  }

  return allGoNames
    .filter((name) => name !== curName)
    .map((name) => ({ name, score: scoreName(name) }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, MAX_GO_SIBLINGS)
    .map(({ name }) => {
      const relativePath = dirRel ? `${dirRel}/${name}` : name
      return { filePath: joinWorktreePath(worktreePath, relativePath), relativePath }
    })
}

export function importCandidates(
  match: LanguageImportMatch,
  family: LanguageFamilyId,
  passive = false
): string[] {
  const { candidates, importedName } = match
  if (!passive) {
    return candidates
  }
  if (!match.isModuleTarget) {
    return candidates.slice(0, MAX_PASSIVE_PROBES)
  }
  // Rust grouped self can also name an enum. Keep parent probes for conventional type names.
  if (family !== 'rust' || !match.searchAllExisting || !/^[A-Z]/.test(importedName)) {
    return []
  }
  return candidates
    .filter((path) => !isModuleFilePath(family, path, importedName))
    .slice(0, MAX_PASSIVE_PROBES)
}
