import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  isPendingVmCheckout,
  type PendingVmCheckoutIndex
} from '../../../shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import { canonicalWorktreeIdentity } from '../../../shared/worktree/identity'
import { normalizePairedServerRow } from '../../../shared/sidebar-list/feed-facts/paired-server-rows'
import type { MobileDesktopRelayListing } from './mobile-desktop-relay-hosts'
import type { PairedWorktreeIndex } from './paired-worktree-index'
import { relayHostFence } from './mobile-relay-host-descriptions'
import { newerServerRows } from './on-demand-server-worktree-rows'
// Why the type-only catalog import: the row source and the catalog name the same two snapshots.
import type { ServerRowsMode } from './mobile-relay-host-catalog'

/** A paired server's workspace as the plugin host's active-workspace context needs it. */
export type PairedWorkspaceContext = {
  worktreeId: string
  /** Path-free host-qualified identity, present when the row carries an instance id. */
  identityKey?: string
  path: string
  branch: string
  displayName: string
}

/** The row reads a context lookup makes, and where it notes the rows it saw. */
export type PairedWorkspaceRowSource = {
  rows: (environmentId: string, fence: string) => readonly MobileRelayServerWorktreeRow[] | null
  /** Feeds the rows this read saw to the index a plugin Git call resolves through. */
  noteRows: (
    environmentId: string,
    fence: string,
    rows: readonly MobileRelayServerWorktreeRow[]
  ) => void
  pendingVmCheckouts?: () => PendingVmCheckoutIndex
}

/** The catalog's row reads, with each read noted into the index a plugin Git call resolves through. */
export function pairedWorkspaceRowSource(
  options: {
    serverRows: {
      rows: (
        environmentId: string,
        fence: string,
        mode?: ServerRowsMode
      ) => readonly MobileRelayServerWorktreeRow[] | null
      sentAt?: (environmentId: string, fence: string, mode?: ServerRowsMode) => number | null
    }
    pendingVmCheckouts?: () => PendingVmCheckoutIndex
  },
  worktreeIndex: PairedWorktreeIndex
): PairedWorkspaceRowSource {
  return {
    // The newer of the two snapshots answers: coarse rows keep branch and display name, so a
    // context read must not stay on an older exact snapshot's values.
    rows: (environmentId, fence) => {
      const serverRows = options.serverRows
      const { sentAt } = serverRows
      // Bind both: the implementations read their state through `this`, and a bare method reference
      // would run with the wrapper as receiver.
      return sentAt
        ? newerServerRows(
            { rows: serverRows.rows.bind(serverRows), sentAt: sentAt.bind(serverRows) },
            environmentId,
            fence
          )
        : serverRows.rows(environmentId, fence)
    },
    noteRows: (environmentId, fence, rows) => worktreeIndex.note(environmentId, fence, rows),
    ...(options.pendingVmCheckouts ? { pendingVmCheckouts: options.pendingVmCheckouts } : {})
  }
}

/** undefined: no rows under the current pairing; null: rows hold no such workspace. */
export function findPairedWorkspaceContext(
  source: PairedWorkspaceRowSource,
  listing: MobileDesktopRelayListing,
  hostId: ExecutionHostId,
  environmentId: string,
  worktreeId: string
): PairedWorkspaceContext | null | undefined {
  const current = listing.environments.find((environment) => environment.id === environmentId)
  const rows = current ? source.rows(environmentId, relayHostFence(current)) : null
  if (!current || !rows) {
    return undefined
  }
  source.noteRows(environmentId, relayHostFence(current), rows)
  const key = worktreeIdentityKey(worktreeId)
  const pending = source.pendingVmCheckouts?.()
  for (const raw of rows) {
    if (raw.removing === true || (pending && isPendingVmCheckout(pending, raw))) {
      continue
    }
    const row = normalizePairedServerRow(hostId, raw)
    if (row && (row.worktreeId === worktreeId || worktreeIdentityKey(row.worktreeId) === key)) {
      const displayName = [row.displayName, row.path].find((label) => label.trim().length > 0)
      return {
        worktreeId: row.worktreeId,
        // The server names its own host `local`; the client-side identity names this pairing.
        ...(row.instanceId
          ? {
              identityKey: canonicalWorktreeIdentity({
                worktreeId: row.worktreeId,
                executionHostId: hostId,
                instanceId: row.instanceId
              })
            }
          : {}),
        path: row.path,
        branch: row.branch,
        displayName: displayName?.trim() ?? ''
      }
    }
  }
  return null
}
