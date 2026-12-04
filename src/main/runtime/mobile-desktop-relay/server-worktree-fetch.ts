import { z } from 'zod'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

// Default pages stop at 200; the phone has no pagination.
export const SERVER_WORKTREE_LIMIT = 10_000
// Stay below the phone 30s timeout so hung servers can fall back to cached rows.
export const SERVER_FETCH_TIMEOUT_MS = 5_000

export const WorktreePsReplySchema = lazyZodSchema(() =>
  z.object({ worktrees: z.array(z.looseObject({})) })
)

/** Collapse server-relative local/SSH hosts to the server id, matching the desktop sidebar. */
export function stampServerWorktreeRows<Row extends { hostId?: string }>(
  environmentId: string,
  rows: readonly Row[]
): (Row & { hostId: `runtime:${string}` })[] {
  const hostId = toRuntimeExecutionHostId(environmentId)
  return rows.map((row) => ({ ...row, hostId }))
}

/** Bound waiting even while the call sits in the desktop queue, before its own timeout starts. */
export async function withinFetchBound<T>(
  refresh: Promise<T>,
  timeoutMs: number
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const bound = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs)
  })
  try {
    return await Promise.race([refresh, bound])
  } finally {
    clearTimeout(timer)
  }
}
