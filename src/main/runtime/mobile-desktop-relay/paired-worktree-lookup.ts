import { describeRelayHost, relayHostFence } from './mobile-relay-host-descriptions'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { PairedWorktreeIndex } from './paired-worktree-index'
import type { ServerWorktreeRows } from './mobile-relay-host-catalog'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { withinFetchBound } from './server-worktree-fetch'

/** Below a plugin's 2 s readContext poll; a miss answers null instead of holding the call. */
export const PAIRED_WORKTREE_LOOKUP_FETCH_TIMEOUT_MS = 1_500
/** A workspace the server does not list must not turn every call into a worktree.ps. */
export const PAIRED_WORKTREE_LOOKUP_MISS_REFETCH_MS = 10_000

export type PairedWorktreeLookupDeps = {
  hosts: MobileDesktopRelayHosts
  serverRows: ServerWorktreeRows
  /** Rows every earlier read noted; cold until one did. */
  worktreeIndex: PairedWorktreeIndex
  /** Miss timestamps, shared with the workspace-context lookup so one throttle covers both. */
  missFetchedAt: Map<string, number>
  now?: () => number
}

/**
 * A paired server's row a plugin call resolves to: the raw worktree id and the pairing revision
 * whose rows named it.
 *
 * The revision travels beside the id so a caller can pin the forwarded call with
 * `expectedPairingRevision`; a source that cannot vouch for one leaves it absent.
 */
export type PairedWorktreeResolution = {
  worktreeId: string
  pairingRevision?: number
}

/**
 * The raw worktree id a paired server knows a workspace by, for a caller that cannot wait for an
 * earlier row read — a plugin Git call can arrive before any workspace context was resolved.
 *
 * Only rows this call's bounded refresh confirmed can answer: rows the desktop already holds may
 * still name a checkout the server has since replaced, and forwarding to that would write into
 * the wrong workspace. A recent miss is throttled instead of fetching again; a reachable host the
 * server really does not list answers null. Why its own module: the catalog's class is at the
 * file-size gate, and this path needs no other part of it.
 */
export async function resolvePairedWorktreeId(
  deps: PairedWorktreeLookupDeps,
  environmentId: string,
  instanceId: string
): Promise<PairedWorktreeResolution | null> {
  // Even before any row is read, list hosts first: an entry noted under an earlier pairing must
  // not be forwarded to the server as it is paired now.
  const initialListing = await deps.hosts.list()
  const host = describeRelayHost(initialListing, environmentId)
  if (!host) {
    return null
  }
  const fence = relayHostFence(host.identity)
  const resolved = (worktreeId: string): PairedWorktreeResolution => ({
    worktreeId,
    pairingRevision: host.identity.pairingRevision
  })
  // Prune rows of servers that vanished; the rows themselves are not trusted before a refresh,
  // because another caller can have refreshed them without this one seeing the server's answer.
  await deps.serverRows.sync(initialListing)
  if (host.health !== 'available') {
    return null
  }
  const missKey = `paired-worktree\0${environmentId}\0${fence}\0${instanceId}`
  const now = (deps.now ?? Date.now)()
  const lastFetch = deps.missFetchedAt.get(missKey)
  if (lastFetch !== undefined && now - lastFetch < PAIRED_WORKTREE_LOOKUP_MISS_REFETCH_MS) {
    // A confirmed miss inside the window: a refresh just ran and the server did not list it.
    return null
  }
  if (deps.missFetchedAt.size >= 64) {
    deps.missFetchedAt.clear()
  }
  // Throttle only what the refresh settled as failed or missing. Recording the attempt before it
  // runs would make a concurrent second call (git.status and git.history arrive together) read
  // an in-flight resolution as a miss and answer `unavailable` although the refresh succeeds.
  const recordMiss = (): void => {
    deps.missFetchedAt.set(missKey, (deps.now ?? Date.now)())
  }
  const refreshed = await withinFetchBound(
    deps.serverRows.refresh(environmentId, host).catch(() => undefined),
    PAIRED_WORKTREE_LOOKUP_FETCH_TIMEOUT_MS
  )
  // A failed or timed-out refresh leaves the last successful rows in place; those may name a
  // checkout the server has already replaced, so a call this one did not confirm cannot answer.
  const listing = refreshed?.listing
  if (!listing) {
    recordMiss()
    return null
  }
  const current = listing.environments.find((environment) => environment.id === environmentId)
  // The request belongs to the pairing that admitted its fetch.
  if (!current || relayHostFence(current) !== relayHostFence(host.identity)) {
    recordMiss()
    return null
  }
  const currentFence = relayHostFence(current)
  const rows = deps.serverRows.rows(environmentId, currentFence)
  if (!rows) {
    recordMiss()
    return null
  }
  deps.worktreeIndex.note(environmentId, currentFence, rows)
  // The index keeps only a bounded prefix of a large read; the rest is matched in the rows here.
  const found =
    deps.worktreeIndex.find(environmentId, currentFence, instanceId) ??
    worktreeIdByInstance(rows, instanceId)
  if (found === null) {
    recordMiss()
    return null
  }
  deps.missFetchedAt.delete(missKey)
  return resolved(found)
}

/** The worktree id of the confirmed row naming this instance, beyond what the bounded index holds. */
function worktreeIdByInstance(
  rows: readonly MobileRelayServerWorktreeRow[],
  instanceId: string
): string | null {
  if (!instanceId) {
    return null
  }
  for (const row of rows) {
    if (row.worktreeInstanceId === instanceId && typeof row.worktreeId === 'string') {
      return row.worktreeId
    }
  }
  return null
}
