import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import {
  getLocalWindowsWslPathIdentity,
  type LocalWindowsWslPathIdentity
} from '../../../../../shared/file-access/wsl-path-aliases'

export type IndexedPath = {
  absolutePath: string
  identity: LocalWindowsWslPathIdentity
}

export class IndexedPathLookup<T> {
  private readonly direct = new Map<string, T>()
  private readonly aliases = new Map<string, T>()
  private readonly wslAliases = new Map<string, T>()
  // Why: bounds an ancestor walk to folder depths a key can match.
  private shortestKey = Infinity
  private longestKey = -1

  constructor(private readonly allowAliases: boolean) {}

  add(path: IndexedPath, value: T): void {
    const { normalizedPath: key, aliasComparisonPath: alias, isWslUnc } = path.identity
    this.shortestKey = Math.min(this.shortestKey, key.length, alias.length)
    this.longestKey = Math.max(this.longestKey, key.length, alias.length)
    this.direct.set(key, value)
    if (!this.allowAliases) {
      return
    }
    this.aliases.set(alias, value)
    if (isWslUnc) {
      this.wslAliases.set(alias, value)
    }
  }

  get minKeyLength(): number {
    return this.shortestKey
  }

  get maxKeyLength(): number {
    return this.longestKey
  }

  get(identity: LocalWindowsWslPathIdentity): T | undefined {
    const direct = this.direct.get(identity.normalizedPath)
    if (direct !== undefined || !this.allowAliases) {
      return direct
    }
    return identity.isWslUnc
      ? this.aliases.get(identity.aliasComparisonPath)
      : this.wslAliases.get(identity.aliasComparisonPath)
  }
}

export function pathIdentity(value: string, allowAliases: boolean): LocalWindowsWslPathIdentity {
  if (allowAliases) {
    return getLocalWindowsWslPathIdentity(value)
  }
  const normalizedPath = normalizeRuntimePathForComparison(value)
  return { normalizedPath, aliasComparisonPath: normalizedPath, isWslUnc: false }
}

/** The file's path below the nearest folder in the lookup, in the watcher's spelling; a moved folder reports only itself. */
export function pathBelowFolderIn(
  folderLookup: IndexedPathLookup<IndexedPath>,
  identity: LocalWindowsWslPathIdentity,
  /** The watched root's normalized path with a trailing `/`. */
  rootPrefix: string
): string | undefined {
  const { normalizedPath: path, isWslUnc } = identity
  const hasAlias = identity.aliasComparisonPath !== path
  let aliasComparisonPath = identity.aliasComparisonPath
  // The watcher reports nothing above its root, so the walk stops there.
  const rootEnd = path.startsWith(rootPrefix) ? rootPrefix.length - 1 : 0
  // An alias spelling has its own lengths, so only an unaliased walk can skip by key length.
  const lowestEnd = Math.max(1, rootEnd, hasAlias ? 0 : folderLookup.minKeyLength)
  const firstEnd = path.lastIndexOf('/', hasAlias ? path.length : folderLookup.maxKeyLength)
  for (let end = firstEnd; end >= lowestEnd; end = path.lastIndexOf('/', end - 1)) {
    const normalizedPath = path.slice(0, end)
    aliasComparisonPath = hasAlias
      ? aliasComparisonPath.slice(0, Math.max(0, aliasComparisonPath.lastIndexOf('/')))
      : normalizedPath
    const folder = folderLookup.get({ normalizedPath, aliasComparisonPath, isWslUnc })
    if (folder) {
      // Key the tab in the watcher's spelling so a later create of the file itself cancels the mark.
      return folder.identity.normalizedPath + path.slice(end)
    }
  }
  return undefined
}
