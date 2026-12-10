import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { lastVerifiedRuntimeStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_RPC_REPLY_TOO_LARGE_CODE } from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import { isJsonStructureLimitError } from '../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import {
  SERVER_FETCH_TIMEOUT_MS,
  fetchServerWorktreeRows,
  fetchServerWorktreeSnapshot,
  type FetchedServerWorktreeSnapshot
} from './server-worktree-fetch'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import type { ServerRowsMode, ServerWorktreeRows } from './mobile-relay-host-catalog'
import {
  describeRelayHost,
  relayHostFence,
  type DescribedRelayHost
} from './mobile-relay-host-descriptions'

type CachedServerWorktrees = FetchedServerWorktreeSnapshot & { fence: string }

/** A server's pairing, runtime (a restart is a new one), protocol version and capabilities. */
function serverRowsEpoch(listing: MobileDesktopRelayListing, host: DescribedRelayHost): string {
  const status = lastVerifiedRuntimeStatus(listing.statusByEnvironmentId.get(host.environmentId))
  const capabilities = [...(status?.capabilities ?? [])].sort()
  return [relayHostFence(host.identity), status?.runtimeProtocolVersion, ...capabilities].join('\0')
}

/** The server built its whole list and could not send it: over the reply size or the reader's JSON limit. */
function isTooLargeReply(outcome: unknown): boolean {
  return outcome instanceof RemoteRuntimeClientError
    ? isJsonStructureLimitError(outcome)
    : (outcome as { error?: { code?: string } }).error?.code === RUNTIME_RPC_REPLY_TOO_LARGE_CODE
}

/** The rows under this pairing fetched last, exact or coarse; exact on a tie. */
export function newerServerRows(
  serverRows: Pick<ServerWorktreeRows, 'sentAt' | 'rows'>,
  environmentId: string,
  fence: string
): readonly MobileRelayServerWorktreeRow[] | null {
  const coarser =
    (serverRows.sentAt(environmentId, fence, 'coarse') ?? -1) >
    (serverRows.sentAt(environmentId, fence) ?? -1)
  return serverRows.rows(environmentId, fence, coarser ? 'coarse' : 'exact')
}

/** Fetch only on phone requests; preserve last-known rows between them. */
export class OnDemandServerWorktreeRows implements ServerWorktreeRows {
  // Exact and coarse rows never share a slot, a join or a delta base.
  private readonly slots: Record<ServerRowsMode, Map<string, CachedServerWorktrees>> = {
    exact: new Map(),
    coarse: new Map()
  }
  // Identity-scoped fetches prevent re-pairing from joining old-server work.
  private readonly refreshing = new Map<string, Promise<MobileDesktopRelayListing | undefined>>()
  // Why: such a server pays a full scan per read and still answers nothing, so a notice must not read it again.
  // Only a new epoch or a phone's retryTooLarge (its user opened the server's screen) reads it once more.
  private readonly tooLargeEpochs = new Map<string, string>()

  constructor(private readonly hosts: MobileDesktopRelayHosts) {}

  // Disconnects retain rows; prune only removed servers when syncing.
  async sync(listing?: MobileDesktopRelayListing): Promise<void> {
    const resolved = listing ?? (await this.hosts.list())
    const configured = new Set(resolved.environments.map((environment) => environment.id))
    for (const cached of [...Object.values(this.slots), this.tooLargeEpochs]) {
      for (const environmentId of cached.keys()) {
        if (!configured.has(environmentId)) {
          cached.delete(environmentId)
        }
      }
    }
  }

  async refresh(
    environmentId: string,
    describedHost?: DescribedRelayHost,
    mode: ServerRowsMode = 'exact',
    retryTooLarge = false
  ): Promise<MobileDesktopRelayListing | undefined> {
    const host = describedHost ?? describeRelayHost(await this.hosts.list(), environmentId)
    if (!host) {
      return undefined
    }
    if (retryTooLarge) {
      this.tooLargeEpochs.delete(host.environmentId)
    } else if (
      this.tooLargeEpochs.has(host.environmentId) &&
      this.tooLarge(host.environmentId, await this.hosts.list())
    ) {
      return undefined
    }
    const key = `${host.environmentId}\0${relayHostFence(host.identity)}\0${mode}`
    const inFlight = this.refreshing.get(key)
    if (inFlight) {
      return inFlight
    }
    const refresh = this.fetchAsDesktop(host, mode).finally(() => this.refreshing.delete(key))
    this.refreshing.set(key, refresh)
    return refresh
  }

  tooLarge(environmentId: string, listing: MobileDesktopRelayListing): boolean {
    const marked = this.tooLargeEpochs.get(environmentId)
    const host = marked === undefined ? undefined : describeRelayHost(listing, environmentId)
    if (!host || serverRowsEpoch(listing, host) !== marked) {
      this.tooLargeEpochs.delete(environmentId)
      return false
    }
    return true
  }

  rows(
    environmentId: string,
    fence: string,
    mode: ServerRowsMode = 'exact'
  ): readonly MobileRelayServerWorktreeRow[] | null {
    const cached = this.slots[mode].get(environmentId)
    return cached && cached.fence === fence ? cached.rows : null
  }

  sentAt(environmentId: string, fence: string, mode: ServerRowsMode = 'exact'): number | null {
    const cached = this.slots[mode].get(environmentId)
    return cached && cached.fence === fence ? cached.sentAt : null
  }

  private async fetchAsDesktop(
    host: DescribedRelayHost,
    mode: ServerRowsMode
  ): Promise<MobileDesktopRelayListing | undefined> {
    const slot = this.slots[mode]
    const fence = relayHostFence(host.identity)
    // The entry this read is sent against; a delta applies to its rows only.
    const held = slot.get(host.environmentId)
    let tooLarge = false
    try {
      const call = (method: 'worktree.ps', params: unknown) =>
        this.hosts
          .call(host, method, params, {
            // Bound the transport too, so the next poll cannot join an indefinitely hung call.
            timeoutMs: SERVER_FETCH_TIMEOUT_MS,
            expected: host.identity
          })
          .then(
            (response) => {
              tooLarge ||= !response.ok && isTooLargeReply(response)
              return response
            },
            (error: unknown) => {
              tooLarge ||= isTooLargeReply(error)
              throw error
            }
          )
      const fetched =
        mode === 'coarse'
          ? await fetchServerWorktreeSnapshot(
              host.environmentId,
              call,
              held?.fence === fence ? held : null
            )
          : await fetchServerWorktreeRows(host.environmentId, call)
      if (!fetched) {
        if (tooLarge) {
          this.tooLargeEpochs.set(
            host.environmentId,
            serverRowsEpoch(await this.hosts.list(), host)
          )
          // Its rows from before it outgrew one reply can't update, so they are never listed or reused:
          // a retry always reads the server.
          for (const cached of Object.values(this.slots)) {
            cached.delete(host.environmentId)
          }
        }
        return undefined
      }
      this.tooLargeEpochs.delete(host.environmentId)
      const postListing = await this.hosts.list()
      // Removed servers must not repopulate rows with late replies.
      if (
        !postListing.environments.some(
          (entry) =>
            entry.id === host.environmentId &&
            relayHostFence(entry) === relayHostFence(host.identity)
        )
      ) {
        return postListing
      }
      // A late reply never replaces an entry it was not sent against.
      if (slot.get(host.environmentId) === held) {
        // Capture identity before dispatch; transport checks cannot see later re-pairing.
        slot.set(host.environmentId, { fence, ...fetched })
      }
      return postListing
    } catch {
      return undefined
    }
  }
}
