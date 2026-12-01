import { posix, win32 } from 'node:path'
import {
  isPathInsideOrEqual,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { RuntimeWorktreePsSummary } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { BotItemCleanupRef } from '../../bots/bot-items-reads'

function isAbsolutePathLike(value: string): boolean {
  return value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:[/\\]/.test(value)
}

function collapseAbsolutePath(value: string): string {
  const wsl = parseWslUncPath(value)
  if (wsl) {
    return `//wsl.localhost/${wsl.distro.toLowerCase()}${posix.normalize(wsl.linuxPath)}`
  }
  if (isWindowsAbsolutePathLike(value)) {
    return win32.normalize(value.replace(/\//g, '\\'))
  }
  return posix.normalize(value)
}

/** Canonical comparison key matching Orca's cross-platform path rules: NFC, `..` collapse, Windows/UNC case fold, WSL distro fold, and macOS APFS case fold. */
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

/** Cross-platform & WSL-aware containment check; collapses `..`/`.` segments and rejects relative paths. */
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
    const wtLinux = normalizeRuntimePathForComparison(posix.normalize(worktreeWsl.linuxPath))
    const fileWsl = parseWslUncPath(filePath)
    if (fileWsl) {
      return (
        fileWsl.distro.toLowerCase() === worktreeWsl.distro.toLowerCase() &&
        isPathInsideOrEqual(
          wtLinux,
          normalizeRuntimePathForComparison(posix.normalize(fileWsl.linuxPath))
        )
      )
    }
    return (
      filePath.startsWith('/') &&
      isPathInsideOrEqual(wtLinux, normalizeRuntimePathForComparison(posix.normalize(filePath)))
    )
  }
  if (parseWslUncPath(filePath)) {
    return false
  }
  const rootKey = canonicalBotWorktreePathKey(worktreePath)
  const fileKey = canonicalBotWorktreePathKey(filePath)
  return rootKey !== null && fileKey !== null && isPathInsideOrEqual(rootKey, fileKey)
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
    const key = canonicalBotWorktreePathKey(summary.path)
    if (key) {
      addId(worktreesByPathKey, key, summary.worktreeId)
    }
    const wsl = parseWslUncPath(summary.path)
    if (wsl) {
      const linuxKey = normalizeRuntimePathForComparison(posix.normalize(wsl.linuxPath))
      addId(wslWorktreesByLinuxKey, linuxKey, summary.worktreeId)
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
      const key = canonicalBotWorktreePathKey(link.ref)
      if (!key) {
        continue
      }
      const isPosixRaw = link.ref.startsWith('/') && !link.ref.startsWith('//')
      for (const ancestor of botWorktreeAncestorPathKeys(key)) {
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
