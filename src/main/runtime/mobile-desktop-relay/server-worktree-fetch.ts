import { z } from 'zod'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'

// Default pages stop at 200; the phone has no pagination.
const SERVER_WORKTREE_LIMIT = 10_000
// Stay below the phone 30s timeout so hung servers can fall back to cached rows.
export const SERVER_FETCH_TIMEOUT_MS = 5_000

const WorktreePsReplySchema = lazyZodSchema(() =>
  z.object({ worktrees: z.array(z.looseObject({})) })
)

function stampServerAgentRows(agents: unknown, hostId: `runtime:${string}`): unknown {
  if (!Array.isArray(agents)) {
    return agents
  }
  let changed = false
  const next = agents.map((agent) => {
    if (
      typeof agent === 'object' &&
      agent !== null &&
      'homeHostId' in agent &&
      typeof agent.homeHostId === 'string' &&
      !agent.homeHostId.startsWith('runtime:')
    ) {
      changed = true
      return { ...agent, homeHostId: hostId }
    }
    return agent
  })
  return changed ? next : agents
}

/** Collapse server-relative local/SSH hosts to the server id, matching the desktop sidebar. */
export function stampServerWorktreeRows<Row extends { hostId?: string; agents?: unknown }>(
  environmentId: string,
  rows: readonly Row[]
): (Row & { hostId: `runtime:${string}` })[] {
  const hostId = toRuntimeExecutionHostId(environmentId)
  return rows.map((row) => {
    const agents = stampServerAgentRows(row.agents, hostId)
    return agents === row.agents ? { ...row, hostId } : { ...row, hostId, agents }
  })
}

/** A server's rows as one desktop worktree.ps answered them, and when that call was sent. */
export type FetchedServerWorktreeRows = {
  rows: MobileRelayServerWorktreeRow[]
  sentAt: number
}

/** Every row of a server, read as the desktop; null when it did not answer with rows. */
export async function fetchServerWorktreeRows(
  environmentId: string,
  call: (method: 'worktree.ps', params: unknown) => Promise<RuntimeRpcResponse<unknown>>
): Promise<FetchedServerWorktreeRows | null> {
  // performance.now() before sending, so any change heard after it outdates these rows.
  const sentAt = performance.now()
  const response = await call('worktree.ps', {
    limit: SERVER_WORKTREE_LIMIT,
    supportsWorktreeVisibilitySourceDefaults: true
  }).catch(() => null)
  const reply = response?.ok ? WorktreePsReplySchema.safeParse(response.result) : null
  return reply?.success
    ? { rows: stampServerWorktreeRows(environmentId, reply.data.worktrees), sentAt }
    : null
}

/** Bound waiting even while a call sits in the desktop queue, before its own timeout starts. */
export async function withinFetchBound<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T | undefined> {
  if (signal?.aborted) {
    return undefined
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const bound = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs)
    if (signal) {
      onAbort = () => resolve(undefined)
      signal.addEventListener('abort', onAbort, { once: true })
    }
  })
  try {
    return await Promise.race([promise, bound])
  } finally {
    clearTimeout(timer)
    if (signal && onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}
