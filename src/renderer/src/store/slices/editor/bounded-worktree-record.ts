export function omitWorktreeRecordKey<T>(
  record: Record<string, T>,
  worktreeId: string
): Record<string, T> {
  const copy = { ...record }
  delete copy[worktreeId]
  return copy
}

/**
 * Updates a per-worktree record while bounding its retained key count using insertion-order LRU.
 * Never evicts `worktreeId` or `activeWorktreeId`.
 */
export function setBoundedWorktreeRecordEntry<T>(
  record: Record<string, T>,
  worktreeId: string,
  value: T,
  maxEntries: number,
  activeWorktreeId?: string | null
): Record<string, T> {
  const next: Record<string, T> = { ...record }
  if (Object.hasOwn(next, worktreeId)) {
    delete next[worktreeId]
  }
  next[worktreeId] = value
  const keys = Object.keys(next)
  if (keys.length <= maxEntries) {
    return next
  }
  let excess = keys.length - maxEntries
  for (const key of keys) {
    if (excess <= 0) {
      break
    }
    if (key === worktreeId || key === activeWorktreeId) {
      continue
    }
    delete next[key]
    excess -= 1
  }
  return next
}
