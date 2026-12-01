import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'
import { toHostRemovalPath } from '../../filesystem/host-tree-removal'
import type { WorktreeRemovalRecord } from './worktree-removal-records'
import { protectedRollbackPaths } from './worktree-trash-rename'

const ownedTrashPathRefCounts = new Map<string, number>()
const protectedTrashPathRefCounts = new Map<string, number>()
const claimedTrashPaths = new Set<string>()

export function adjustOwnedTrashPath(trashPath: string | undefined, delta: 1 | -1): void {
  if (!trashPath) {
    return
  }
  const canonical = canonicalWorktreePath(trashPath)
  const next = (ownedTrashPathRefCounts.get(canonical) ?? 0) + delta
  if (next > 0) {
    ownedTrashPathRefCounts.set(canonical, next)
  } else {
    ownedTrashPathRefCounts.delete(canonical)
  }
}

export function adjustProtectedTrashPath(trashPath: string | undefined, delta: 1 | -1): void {
  if (!trashPath) {
    return
  }
  const canonical = canonicalWorktreePath(trashPath)
  const next = (protectedTrashPathRefCounts.get(canonical) ?? 0) + delta
  if (next > 0) {
    protectedTrashPathRefCounts.set(canonical, next)
  } else {
    protectedTrashPathRefCounts.delete(canonical)
  }
}

export function trackRecordTrashOwnership(
  previous: WorktreeRemovalRecord | undefined,
  next: WorktreeRemovalRecord | undefined
): void {
  if (previous?.trashPath !== next?.trashPath) {
    adjustOwnedTrashPath(previous?.trashPath, -1)
    adjustOwnedTrashPath(next?.trashPath, 1)
  }
  const prevProtected = previous?.trashProtected ? previous.trashPath : undefined
  const nextProtected = next?.trashProtected ? next.trashPath : undefined
  if (prevProtected !== nextProtected) {
    adjustProtectedTrashPath(prevProtected, -1)
    adjustProtectedTrashPath(nextProtected, 1)
  }
}

export class IndexedFailedWorktreeRemovals extends Map<string, WorktreeRemovalRecord> {
  override set(id: string, record: WorktreeRemovalRecord): this {
    const previous = this.get(id)
    super.set(id, record)
    if (previous?.trashPath !== record.trashPath) {
      adjustOwnedTrashPath(previous?.trashPath, -1)
      adjustOwnedTrashPath(record.trashPath, 1)
      adjustProtectedTrashPath(previous?.trashPath, -1)
      adjustProtectedTrashPath(record.trashPath, 1)
    }
    return this
  }

  override delete(id: string): boolean {
    const previous = this.get(id)
    if (!previous) {
      return false
    }
    const deleted = super.delete(id)
    if (deleted) {
      adjustOwnedTrashPath(previous.trashPath, -1)
      adjustProtectedTrashPath(previous.trashPath, -1)
    }
    return deleted
  }

  override clear(): void {
    const existing = [...this.values()]
    super.clear()
    for (const record of existing) {
      adjustOwnedTrashPath(record.trashPath, -1)
      adjustProtectedTrashPath(record.trashPath, -1)
    }
  }
}

/** Live O(1) check: true when any pending or failed removal owns this canonical trash path. */
export function isOwnedWorktreeTrashPath(targetPath: string): boolean {
  return ownedTrashPathRefCounts.has(canonicalWorktreePath(targetPath))
}

/** Failed rollback or cleanup records are durable protection against automatic deletion. */
export function isProtectedWorktreeTrashPath(targetPath: string): boolean {
  return (
    protectedTrashPathRefCounts.has(canonicalWorktreePath(targetPath)) ||
    protectedRollbackPaths.has(toHostRemovalPath(targetPath))
  )
}

/** Claim an unowned trash path for startup sweep; returns null if a removal, protection or sweep already owns it. */
export function tryClaimWorktreeTrashPath(targetPath: string): (() => void) | null {
  const canonical = canonicalWorktreePath(targetPath)
  if (
    claimedTrashPaths.has(canonical) ||
    ownedTrashPathRefCounts.has(canonical) ||
    protectedTrashPathRefCounts.has(canonical) ||
    protectedRollbackPaths.has(toHostRemovalPath(targetPath))
  ) {
    return null
  }
  claimedTrashPaths.add(canonical)
  return () => {
    claimedTrashPaths.delete(canonical)
  }
}
