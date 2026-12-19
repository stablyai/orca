import { defineMethod, type RpcContext } from '../../core'
import {
  resolveWorktreeCatalogSnapshot,
  WorktreeCatalogRowHashes
} from '../../workspace-client-views/worktree-catalog-snapshot'
import {
  MOBILE_RELAY_HOST_WORKTREES_METHOD,
  MOBILE_RELAY_HOSTS_LIST_METHOD,
  MOBILE_RELAY_HOSTS_UNWATCH_ROWS_METHOD,
  MobileRelayHostWorktreesParamsSchema
} from '../../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RelayPhoneReader } from '../../../mobile-desktop-relay/mobile-relay-host-rows-announcer'

// Per relayed server, so a phone's re-read after one row changed hashes that row, not the whole server.
const rowHashesByServer = new Map<string, WorktreeCatalogRowHashes>()

function serverRowHashes(hostId: string): WorktreeCatalogRowHashes {
  let rowHashes = rowHashesByServer.get(hostId)
  if (!rowHashes) {
    // Relayed rows are never mutated once cached, so a row the desktop hands back as the same object is unchanged.
    rowHashes = new WorktreeCatalogRowHashes({ trustRowIdentity: true })
    rowHashesByServer.set(hostId, rowHashes)
  }
  return rowHashes
}

// Holds a watch for this phone until it disconnects; a phone that can't hear the events costs none.
function capablePhone(ctx: RpcContext, key: string): RelayPhoneReader | undefined {
  const { connectionId, runtime } = ctx
  return connectionId &&
    ctx.clientCapabilities?.includes(MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY)
    ? {
        connectionId,
        // A phone that left while the read awaited is already cleaned up, so it releases now.
        onClose: (release) =>
          ctx.signal?.aborted
            ? release()
            : runtime.registerSubscriptionCleanup(`${key}:${connectionId}`, release, connectionId)
      }
    : undefined
}

export const MOBILE_RELAY_HOSTS_METHODS = [
  defineMethod({
    name: MOBILE_RELAY_HOSTS_LIST_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, ctx) =>
      (await ctx.mobileRelayHosts?.list(capablePhone(ctx, 'relay-host-list'))) ?? { hosts: [] }
  }),
  defineMethod({
    name: MOBILE_RELAY_HOST_WORKTREES_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: MobileRelayHostWorktreesParamsSchema,
    handler: async (params, ctx) => {
      const reader = capablePhone(ctx, `relay-host-rows:${params.hostId}`)
      // Why: like worktree.ps, snapshot pollers get coarse activity so server terminal output does not move the id every poll.
      const snapshotPoll = params.afterSnapshotId !== undefined || params.acceptRowDelta === true
      const options = {
        ...(snapshotPoll ? { coarseActivity: true as const } : {}),
        ...(params.retryTooLarge ? { retryTooLarge: true as const } : {})
      }
      const result = (await (snapshotPoll || params.retryTooLarge
        ? ctx.mobileRelayHosts?.worktrees(params.hostId, reader, options)
        : ctx.mobileRelayHosts?.worktrees(params.hostId, reader))) ?? { worktrees: null }
      // Why: a server without rows yet gets the plain reply.
      if (!result.worktrees) {
        rowHashesByServer.delete(params.hostId)
        return result
      }
      if (!snapshotPoll) {
        return result
      }
      // Pass the full catalog (including tooLarge) so snapshot/delta/unchanged replies keep the
      // oversized marker when asleep fallback rows are also present.
      const snapshot = resolveWorktreeCatalogSnapshot(
        result,
        params,
        serverRowHashes(params.hostId)
      )
      return result.tooLarge ? { ...snapshot, tooLarge: true as const } : snapshot
    }
  }),
  defineMethod({
    name: MOBILE_RELAY_HOSTS_UNWATCH_ROWS_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, ctx) => {
      if (ctx.connectionId) {
        ctx.mobileRelayHosts?.releaseRowHolds?.(ctx.connectionId)
      }
      return { ok: true }
    }
  })
]
