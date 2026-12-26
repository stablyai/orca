const MAX_TOMBSTONES_PER_SCOPE = 256
const deletedByScope = new Map<string, Set<string>>()

function trimUnprotected(deleted: Set<string>, protectedIds?: ReadonlySet<string>): void {
  if (deleted.size <= MAX_TOMBSTONES_PER_SCOPE) {
    return
  }
  for (const candidate of deleted) {
    if (deleted.size <= MAX_TOMBSTONES_PER_SCOPE) {
      break
    }
    if (!protectedIds?.has(candidate)) {
      deleted.delete(candidate)
    }
  }
}

export function recordDeletedAnnotationIds(
  scope: string,
  ids: Iterable<string>,
  protectedIds?: ReadonlySet<string>
): void {
  let deleted = deletedByScope.get(scope)
  for (const id of ids) {
    if (!deleted) {
      deleted = new Set<string>()
      deletedByScope.set(scope, deleted)
    }
    deleted.add(id)
  }
  if (deleted) {
    trimUnprotected(deleted, protectedIds)
  }
}

export function readDeletedAnnotationIds(scope: string): ReadonlySet<string> | undefined {
  return deletedByScope.get(scope)
}

export function releaseSettledAnnotationTombstones(
  scope: string,
  settledIds: ReadonlySet<string>,
  stillProtectedIds?: ReadonlySet<string>
): void {
  const deleted = deletedByScope.get(scope)
  if (!deleted) {
    return
  }
  for (const id of settledIds) {
    if (!stillProtectedIds?.has(id)) {
      deleted.delete(id)
    }
  }
  trimUnprotected(deleted, stillProtectedIds)
  if (deleted.size === 0) {
    deletedByScope.delete(scope)
  }
}

export function clearAnnotationTombstones(scope: string): void {
  deletedByScope.delete(scope)
}
