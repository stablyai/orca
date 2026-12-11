export function omitWorktreeRecordKey<T>(
  record: Record<string, T>,
  worktreeId: string
): Record<string, T> {
  const copy = { ...record }
  delete copy[worktreeId]
  return copy
}

export function omitWorktreeRecordKeys<T>(
  record: Record<string, T>,
  keysToOmit: readonly string[]
): Record<string, T> {
  if (keysToOmit.length === 0) {
    return record
  }
  let copy: Record<string, T> | undefined
  for (const key of keysToOmit) {
    if (Object.hasOwn(record, key)) {
      copy ??= { ...record }
      delete copy[key]
    }
  }
  return copy ?? record
}

/**
 * Selects oldest keys beyond `maxEntries` when inserting a new key, without mutating existing keys
 * (preserving V8 fast-object mode). Never evicts `worktreeId` or `activeWorktreeId`.
 */
export function selectEvictedWorktreeKeys(
  record: Record<string, unknown>,
  worktreeId: string,
  maxEntries: number,
  activeWorktreeId?: string | null,
  pinnedKeys?: ReadonlySet<string>
): string[] {
  const keys = Object.keys(record)
  const projectedCount = Object.hasOwn(record, worktreeId) ? keys.length : keys.length + 1
  let excess = projectedCount - maxEntries
  if (excess <= 0) {
    return []
  }
  const evicted: string[] = []
  for (const key of keys) {
    if (excess <= 0) {
      break
    }
    if (key === worktreeId || key === activeWorktreeId || pinnedKeys?.has(key)) {
      continue
    }
    evicted.push(key)
    excess -= 1
  }
  return evicted
}

export function setBoundedWorktreeRecordEntry<T>(
  record: Record<string, T>,
  worktreeId: string,
  value: T,
  maxEntries: number,
  activeWorktreeId?: string | null,
  pinnedKeys?: ReadonlySet<string>
): Record<string, T> {
  const evicted = selectEvictedWorktreeKeys(
    record,
    worktreeId,
    maxEntries,
    activeWorktreeId,
    pinnedKeys
  )
  const next: Record<string, T> = { ...record, [worktreeId]: value }
  for (const key of evicted) {
    delete next[key]
  }
  return next
}

/** Caps per-worktree git status entries while pinning the active worktree and any worktree in conflict. */
export function setBoundedGitStatusRecord<T>(
  record: Record<string, T>,
  worktreeId: string,
  value: T,
  maxEntries: number,
  activeWorktreeId: string | null | undefined,
  conflictOperationByWorktree: Record<string, string>
): Record<string, T> {
  let pinned: Set<string> | undefined
  if (Object.keys(record).length >= maxEntries) {
    for (const [id, op] of Object.entries(conflictOperationByWorktree)) {
      if (op !== 'unknown') {
        pinned ??= new Set()
        pinned.add(id)
      }
    }
  }
  return setBoundedWorktreeRecordEntry(
    record,
    worktreeId,
    value,
    maxEntries,
    activeWorktreeId,
    pinned
  )
}
