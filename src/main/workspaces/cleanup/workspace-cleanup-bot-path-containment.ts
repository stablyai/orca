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

function collapseAbsolutePath(value: string): string {
  const wsl = parseWslUncPath(value)
  if (wsl) {
    const normalizedLinux = posix.normalize(wsl.linuxPath)
    const drvfs = toWindowsWslDrivePath(normalizedLinux)
    if (drvfs) {
      return win32.normalize(drvfs)
    }
    return `//wsl.localhost/${wsl.distro.toLowerCase()}${normalizedLinux}`
  }
  if (isWindowsAbsolutePathLike(value)) {
    return win32.normalize(value.replace(/\//g, '\\'))
  }
  return posix.normalize(value)
}

/** Canonical comparison key matching Orca's cross-platform path rules: NFC, `..` collapse, Windows/UNC/drvfs case fold, WSL distro fold, and macOS APFS case fold. */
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

/** Canonical path keys that identify a worktree root (includes WSL Linux key for non-drvfs WSL paths). */
export function botWorktreePathLookupKeys(worktreePath: string): {
  canonicalKey: string | null
  wslLinuxKey: string | null
} {
  const canonicalKey = canonicalBotWorktreePathKey(worktreePath)
  const wsl = parseWslUncPath(worktreePath)
  const wslLinuxKey =
    wsl && !toWindowsWslDrivePath(posix.normalize(wsl.linuxPath))
      ? normalizeRuntimePathForComparison(posix.normalize(wsl.linuxPath))
      : null
  return { canonicalKey, wslLinuxKey }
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
  const isPosixRaw = filePath.startsWith('/') && !filePath.startsWith('//')
  const ancestors = new Set(botWorktreeAncestorPathKeys(key))
  if (isPosixRaw) {
    const drvfsKey = drvfsDriveKeyFromLinuxPath(filePath)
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
  const worktreeWsl = parseWslUncPath(worktreePath)
  if (worktreeWsl) {
    const wtLinux = posix.normalize(worktreeWsl.linuxPath)
    const wtDrvfs = drvfsDriveKeyFromLinuxPath(wtLinux)
    if (wtDrvfs) {
      const fileKeys = botFileLinkAncestorLookupKeys(filePath).canonicalAncestors
      return fileKeys.includes(wtDrvfs)
    }
    const wtLinuxKey = normalizeRuntimePathForComparison(wtLinux)
    const fileWsl = parseWslUncPath(filePath)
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
      filePath.startsWith('/') &&
      !filePath.startsWith('//') &&
      isPathInsideOrEqual(wtLinuxKey, normalizeRuntimePathForComparison(posix.normalize(filePath)))
    )
  }
  const rootKey = canonicalBotWorktreePathKey(worktreePath)
  if (!rootKey) {
    return false
  }
  const fileWsl = parseWslUncPath(filePath)
  if (fileWsl && !toWindowsWslDrivePath(posix.normalize(fileWsl.linuxPath))) {
    return false
  }
  return botFileLinkAncestorLookupKeys(filePath).canonicalAncestors.includes(rootKey)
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
    const { canonicalKey, wslLinuxKey } = botWorktreePathLookupKeys(summary.path)
    if (canonicalKey) {
      addId(worktreesByPathKey, canonicalKey, summary.worktreeId)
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
