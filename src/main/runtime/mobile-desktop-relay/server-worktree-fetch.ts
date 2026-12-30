import { z } from 'zod'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { noteSnoozesRead } from './relayed-snooze-countdowns'
import type { ServerRowReader } from './server-reads-in-parts'
import {
  catalogRuntimeId,
  type MobileRelayServerWorktreeRow
} from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'

// Default pages stop at 200; the phone has no pagination.
const SERVER_WORKTREE_LIMIT = 10_000
// Stay below the phone 30s timeout so hung servers can fall back to cached rows.
export const SERVER_FETCH_TIMEOUT_MS = 5_000

const WorktreePsReplySchema = lazyZodSchema(() =>
  z.object({ worktrees: z.array(z.looseObject({})), truncated: z.boolean().optional() })
)

export const truncatedServerRows = new WeakSet<readonly MobileRelayServerWorktreeRow[]>()
const sourceHosts = new WeakMap<object, string>()

export function serverRowKey(row: MobileRelayServerWorktreeRow) {
  const host = parseExecutionHostId(sourceHosts.get(row) ?? 'local')
  const id = row.worktreeId
  return typeof id === 'string' ? composeWorktreeHostIdentity(host?.id, id) : null
}

/** Collapse server-relative local/SSH hosts to the server id, matching the desktop sidebar. */
function stampServerWorktreeRows<Row extends { hostId?: string }>(
  environmentId: string,
  rows: readonly Row[],
  truncated = false
): (Row & { hostId: `runtime:${string}` })[] {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const page = rows.map((row) => {
    const stamped = { ...row, hostId }
    noteSnoozesRead(stamped)
    if (row.hostId !== 'local') {
      sourceHosts.set(stamped, row.hostId ?? '')
    }
    return stamped
  })
  if (truncated) {
    truncatedServerRows.add(page)
  }
  return page
}

/** A server's rows as one desktop worktree.ps answered them, and when that call was sent. */
export type FetchedServerWorktreeRows = Readonly<{
  rows: readonly MobileRelayServerWorktreeRow[]
  runtimeId?: string
  sentAt: number
  receivedAt: number
}>

/** Every row of a server, read as the desktop; null when it did not answer with rows. */
export async function fetchServerWorktreeRows(
  environmentId: string,
  call: ServerRowReader
): Promise<FetchedServerWorktreeRows | null> {
  // performance.now() right before dispatch, so any change heard after it outdates these rows.
  let sentAt = performance.now()
  const response = await call(
    'worktree.ps',
    {
      limit: SERVER_WORKTREE_LIMIT,
      supportsWorktreeVisibilitySourceDefaults: true,
      omitIdleCompanions: true
    },
    () => {
      sentAt = performance.now()
    }
  ).catch(() => null)
  const reply = response?.ok ? WorktreePsReplySchema.safeParse(response.result) : null
  return reply?.success
    ? {
        rows: stampServerWorktreeRows(environmentId, reply.data.worktrees, reply.data.truncated),
        runtimeId: catalogRuntimeId(response?._meta?.runtimeId),
        sentAt,
        receivedAt: performance.now()
      }
    : null
}

// Opt-in snapshot reply shapes; a server that ignores the params answers the full shape.
const WorktreePsSnapshotReplySchema = lazyZodSchema(() =>
  z.union([
    z.object({ unchanged: z.literal(true), snapshotId: z.string() }),
    z.object({
      snapshotId: z.string(),
      truncated: z.boolean().optional(),
      baseSnapshotId: z.string(),
      rowsFromBase: z.array(z.union([z.number(), z.looseObject({})]))
    }),
    WorktreePsReplySchema.extend({ snapshotId: z.string().optional() })
  ])
)

/** Snapshot-read rows plus the server snapshot they are, the next read's delta base. */
export type FetchedServerWorktreeSnapshot = FetchedServerWorktreeRows & {
  snapshotId?: string | null
}

/**
 * A row-delta server's coarse rows read against `base`: unchanged rows keep base's objects, so only
 * changed rows cross the link or get parsed. A reply that does not rebuild exactly from base costs
 * one full read; a partly rebuilt list is never returned. Null when the server answered no rows.
 */
export async function fetchServerWorktreeSnapshot(
  environmentId: string,
  call: ServerRowReader,
  base: Pick<FetchedServerWorktreeSnapshot, 'rows' | 'snapshotId'> | null
): Promise<FetchedServerWorktreeSnapshot | null> {
  let sentAt = performance.now()
  const afterSnapshotId = base?.snapshotId ?? null
  const response = await call(
    'worktree.ps',
    {
      limit: SERVER_WORKTREE_LIMIT,
      supportsWorktreeVisibilitySourceDefaults: true,
      omitIdleCompanions: true,
      afterSnapshotId,
      acceptRowDelta: true
    },
    () => {
      sentAt = performance.now()
    }
  ).catch(() => null)
  const reply = response?.ok ? WorktreePsSnapshotReplySchema.safeParse(response.result) : null
  if (!reply?.success) {
    // A reply that does not parse costs one full read, like a delta that does not rebuild.
    return reply && afterSnapshotId !== null
      ? fetchServerWorktreeSnapshot(environmentId, call, null)
      : null
  }
  const data = reply.data
  const runtimeId = catalogRuntimeId(response?._meta?.runtimeId)
  if ('worktrees' in data) {
    const rows = stampServerWorktreeRows(environmentId, data.worktrees, data.truncated)
    const snapshotId = data.snapshotId ?? null
    return { rows, runtimeId, sentAt, receivedAt: performance.now(), snapshotId }
  }
  const rows =
    base && afterSnapshotId !== null
      ? rebuildFromBase(environmentId, data, base.rows, afterSnapshotId)
      : null
  if (rows) {
    if ('truncated' in data && data.truncated) {
      truncatedServerRows.add(rows)
    }
    return { rows, runtimeId, sentAt, receivedAt: performance.now(), snapshotId: data.snapshotId }
  }
  return afterSnapshotId === null ? null : fetchServerWorktreeSnapshot(environmentId, call, null)
}

function rebuildFromBase(
  environmentId: string,
  reply:
    | { unchanged: true; snapshotId: string }
    | { baseSnapshotId: string; rowsFromBase: (number | Record<string, unknown>)[] },
  baseRows: readonly MobileRelayServerWorktreeRow[],
  afterSnapshotId: string
): readonly MobileRelayServerWorktreeRow[] | null {
  if ('unchanged' in reply) {
    return reply.snapshotId === afterSnapshotId ? baseRows : null
  }
  if (reply.baseSnapshotId !== afterSnapshotId) {
    return null
  }
  const rows: MobileRelayServerWorktreeRow[] = []
  for (const entry of reply.rowsFromBase) {
    const row =
      typeof entry === 'number'
        ? Number.isInteger(entry)
          ? baseRows[entry]
          : undefined
        : stampServerWorktreeRows(environmentId, [entry])[0]
    if (!row) {
      return null
    }
    rows.push(row)
  }
  return rows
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
