import { posix, win32 } from 'node:path'
import {
  isPathInsideOrEqual,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath, toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { BotItemCleanupRef } from '../../bots/bot-items-reads'

function isAbsolutePathLike(value: string): boolean {
  return value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:[/\\]/.test(value)
}

function drvfsDriveKeyFromLinuxPath(linuxPath: string): string | null {
  const drive = toWindowsWslDrivePath(posix.normalize(linuxPath))
  return drive ? normalizeRuntimePathForComparison(win32.normalize(drive)) : null
}

function stripWindowsNamespacePrefix(value: string): string {
  const normalizedSlashes = value.replace(/\//g, '\\')
  if (/^\\\\[?.]\\UNC\\/i.test(normalizedSlashes)) {
    return `\\\\${normalizedSlashes.slice(8)}`
  }
  if (/^\\\\[?.]\\[A-Za-z]:\\/.test(normalizedSlashes)) {
    return normalizedSlashes.slice(4)
  }
  return value
}

function collapseAbsolutePath(value: string): string {
  const stripped = stripWindowsNamespacePrefix(value)
  const wsl = parseWslUncPath(stripped)
  if (wsl) {
    const normalizedLinux = posix.normalize(wsl.linuxPath)
    const drvfs = toWindowsWslDrivePath(normalizedLinux)
    if (drvfs) {
      return win32.normalize(drvfs)
    }
    return `//wsl.localhost/${wsl.distro.toLowerCase()}${normalizedLinux}`
  }
  if (isWindowsAbsolutePathLike(stripped)) {
    return win32.normalize(stripped.replace(/\//g, '\\'))
  }
  return posix.normalize(stripped)
}

/** Canonical comparison key matching Orca's cross-platform path rules: NFC, `..` collapse, Windows/UNC/namespace/drvfs case fold, WSL distro fold, and macOS APFS case fold. */
export function canonicalBotWorktreePathKey(value: string): string | null {
  if (!value || !isAbsolutePathLike(value)) {
    return null
  }
  const collapsed = collapseAbsolutePath(value)
  const key = normalizeRuntimePathForComparison(collapsed)
  if (process.platform === 'darwin' && !isWindowsAbsolutePathLike(collapsed)) {
    return key.toLowerCase()
  }
  return key
}

/** Canonical path keys that identify a worktree root (includes WSL Linux key and symmetric drvfs drive key for `/mnt/<drive>/...`). */
export function botWorktreePathLookupKeys(worktreePath: string): {
  canonicalKey: string | null
  wslLinuxKey: string | null
  drvfsKey: string | null
} {
  const canonicalKey = canonicalBotWorktreePathKey(worktreePath)
  const stripped = stripWindowsNamespacePrefix(worktreePath)
  const wsl = parseWslUncPath(stripped)
  const wslLinuxKey =
    wsl && !toWindowsWslDrivePath(posix.normalize(wsl.linuxPath))
      ? normalizeRuntimePathForComparison(posix.normalize(wsl.linuxPath))
      : null
  const isPosixRaw = stripped.startsWith('/') && !stripped.startsWith('//')
  const drvfsKey = isPosixRaw ? drvfsDriveKeyFromLinuxPath(stripped) : null
  return { canonicalKey, wslLinuxKey, drvfsKey }
}

/** All ancestor keys a linked file path can match (including drvfs Windows-drive key for `/mnt/<drive>/...` POSIX spellings). */
export function botFileLinkAncestorLookupKeys(filePath: string): {
  canonicalAncestors: string[]
  isPosixRaw: boolean
} {
  const key = canonicalBotWorktreePathKey(filePath)
  if (!key) {
    return { canonicalAncestors: [], isPosixRaw: false }
  }
  const stripped = stripWindowsNamespacePrefix(filePath)
  const isPosixRaw = stripped.startsWith('/') && !stripped.startsWith('//')
  const ancestors = new Set(botWorktreeAncestorPathKeys(key))
  if (isPosixRaw) {
    const drvfsKey = drvfsDriveKeyFromLinuxPath(stripped)
    if (drvfsKey) {
      for (const ancestor of botWorktreeAncestorPathKeys(drvfsKey)) {
        ancestors.add(ancestor)
      }
    }
  }
  return { canonicalAncestors: [...ancestors], isPosixRaw }
}

/** Cross-platform & WSL/drvfs-aware containment check; collapses `..`/`.` segments and rejects relative paths. */
export function isFilePathInsideWorktree(filePath: string, worktreePath: string): boolean {
  if (
    !filePath ||
    !worktreePath ||
    !isAbsolutePathLike(filePath) ||
    !isAbsolutePathLike(worktreePath)
  ) {
    return false
  }
  const strippedWorktree = stripWindowsNamespacePrefix(worktreePath)
  const strippedFile = stripWindowsNamespacePrefix(filePath)
  const worktreeWsl = parseWslUncPath(strippedWorktree)
  if (worktreeWsl) {
    const wtLinux = posix.normalize(worktreeWsl.linuxPath)
    const wtDrvfs = drvfsDriveKeyFromLinuxPath(wtLinux)
    if (wtDrvfs) {
      const fileKeys = botFileLinkAncestorLookupKeys(strippedFile).canonicalAncestors
      return fileKeys.includes(wtDrvfs)
    }
    const wtLinuxKey = normalizeRuntimePathForComparison(wtLinux)
    const fileWsl = parseWslUncPath(strippedFile)
    if (fileWsl) {
      return (
        fileWsl.distro.toLowerCase() === worktreeWsl.distro.toLowerCase() &&
        isPathInsideOrEqual(
          wtLinuxKey,
          normalizeRuntimePathForComparison(posix.normalize(fileWsl.linuxPath))
        )
      )
    }
    return (
      strippedFile.startsWith('/') &&
      !strippedFile.startsWith('//') &&
      isPathInsideOrEqual(
        wtLinuxKey,
        normalizeRuntimePathForComparison(posix.normalize(strippedFile))
      )
    )
  }
  const { canonicalKey: rootKey, drvfsKey } = botWorktreePathLookupKeys(strippedWorktree)
  if (!rootKey) {
    return false
  }
  const fileWsl = parseWslUncPath(strippedFile)
  if (fileWsl && !toWindowsWslDrivePath(posix.normalize(fileWsl.linuxPath))) {
    return false
  }
  const ancestors = botFileLinkAncestorLookupKeys(strippedFile).canonicalAncestors
  return ancestors.includes(rootKey) || (drvfsKey !== null && ancestors.includes(drvfsKey))
}

export function botWorktreeAncestorPathKeys(pathKey: string): string[] {
  const ancestors: string[] = [pathKey]
  let current = pathKey
  for (;;) {
    const slash = current.lastIndexOf('/')
    if (slash === -1) {
      break
    }
    if (slash === 0) {
      if (current !== '/') {
        ancestors.push('/')
      }
      break
    }
    if (slash === 2 && /^[a-z]:\//i.test(current)) {
      const root = current.slice(0, 3)
      if (current !== root) {
        ancestors.push(root)
      }
      break
    }
    // Stop before collapsing UNC `//host` into `/` or `//`.
    if (current.startsWith('//') && slash <= 1) {
      break
    }
    current = current.slice(0, slash)
    ancestors.push(current)
  }
  return ancestors
}

/** Maps each candidate worktree ID to open bot items that link any file inside it (O(worktrees + fileLinks × depth)). */
export function buildBotWorktreeFileHoldMap(
  openBotItems: readonly BotItemCleanupRef[],
  summaries: readonly Pick<RuntimeWorktreePsSummary, 'worktreeId' | 'path'>[]
): Map<string, Set<BotItemCleanupRef>> {
  const byWorktreeFile = new Map<string, Set<BotItemCleanupRef>>()
  const worktreesByPathKey = new Map<string, string[]>()
  const wslWorktreesByLinuxKey = new Map<string, string[]>()
  const addId = (map: Map<string, string[]>, key: string, id: string): void => {
    const list = map.get(key)
    if (list) {
      list.push(id)
    } else {
      map.set(key, [id])
    }
  }
  for (const summary of summaries) {
    const { canonicalKey, wslLinuxKey, drvfsKey } = botWorktreePathLookupKeys(summary.path)
    if (canonicalKey) {
      addId(worktreesByPathKey, canonicalKey, summary.worktreeId)
    }
    if (drvfsKey && drvfsKey !== canonicalKey) {
      addId(worktreesByPathKey, drvfsKey, summary.worktreeId)
    }
    if (wslLinuxKey) {
      addId(wslWorktreesByLinuxKey, wslLinuxKey, summary.worktreeId)
    }
  }
  const attach = (worktreeId: string, item: BotItemCleanupRef): void => {
    let set = byWorktreeFile.get(worktreeId)
    if (!set) {
      set = new Set()
      byWorktreeFile.set(worktreeId, set)
    }
    set.add(item)
  }
  for (const item of openBotItems) {
    for (const link of item.links) {
      if (link.kind !== 'file') {
        continue
      }
      const { canonicalAncestors, isPosixRaw } = botFileLinkAncestorLookupKeys(link.ref)
      for (const ancestor of canonicalAncestors) {
        for (const wtId of worktreesByPathKey.get(ancestor) ?? []) {
          attach(wtId, item)
        }
        if (isPosixRaw) {
          for (const wtId of wslWorktreesByLinuxKey.get(ancestor) ?? []) {
            attach(wtId, item)
          }
        }
      }
    }
  }
  return byWorktreeFile
}
