// Orders work that files something into a workspace (a chat move) with that workspace's row removal.
// The lifecycle queue is off in shipped builds and folder-row removal never takes it, so this
// fence is what keeps a chat from landing in a workspace whose row a removal is dropping.
// Keyed by workspace id alone: same-id twins on other hosts share every record keyed by the id.

/** Commits filing something into a workspace, by workspace id. */
const arriving = new Map<string, Set<Promise<unknown>>>()
/** Removals in progress, by workspace id; a count, as two removals of one id can overlap. */
const removing = new Map<string, number>()

/** Runs `commit` unless the workspace is being removed (null). A removal that starts while it
 *  runs waits for it, so whatever it files there is in place before the row goes. */
export async function arriveUnlessRemoving<T>(
  workspaceId: string,
  commit: () => Promise<T>
): Promise<T | null> {
  if (removing.has(workspaceId)) {
    return null
  }
  const run = commit()
  let pending = arriving.get(workspaceId)
  if (!pending) {
    pending = new Set()
    arriving.set(workspaceId, pending)
  }
  pending.add(run)
  try {
    return await run
  } finally {
    pending.delete(run)
    if (pending.size === 0 && arriving.get(workspaceId) === pending) {
      arriving.delete(workspaceId)
    }
  }
}

/** Refuses new arrivals into the workspace, then waits for the ones already running. Call the
 *  returned release when the removal ends, whether it removed the row or not. */
export async function holdOffArrivals(workspaceId: string): Promise<() => void> {
  const hold = startHoldingOffArrivals(workspaceId)
  await hold.arrived
  return hold.release
}

/** holdOffArrivals for a caller whose next steps must stay synchronous: refuses arrivals at once,
 *  and `arrived` is null when none is running, so there is nothing to await. */
export function startHoldingOffArrivals(workspaceId: string): {
  release: () => void
  arrived: Promise<unknown> | null
} {
  removing.set(workspaceId, (removing.get(workspaceId) ?? 0) + 1)
  let released = false
  const release = (): void => {
    if (released) {
      return
    }
    released = true
    const left = (removing.get(workspaceId) ?? 1) - 1
    if (left > 0) {
      removing.set(workspaceId, left)
    } else {
      removing.delete(workspaceId)
    }
  }
  const pending = arriving.get(workspaceId)
  return { release, arrived: pending ? Promise.allSettled(pending) : null }
}
