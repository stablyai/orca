import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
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

  constructor(private readonly hosts: MobileDesktopRelayHosts) {}

  // Disconnects retain rows; prune only removed servers when syncing.
  async sync(listing?: MobileDesktopRelayListing): Promise<void> {
    const resolved = listing ?? (await this.hosts.list())
    const configured = new Set(resolved.environments.map((environment) => environment.id))
    for (const cached of Object.values(this.slots)) {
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
    mode: ServerRowsMode = 'exact'
  ): Promise<MobileDesktopRelayListing | undefined> {
    const host = describedHost ?? describeRelayHost(await this.hosts.list(), environmentId)
    if (!host) {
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
    try {
      const call = (method: 'worktree.ps', params: unknown) =>
        this.hosts.call(host, method, params, {
          // Bound the transport too, so the next poll cannot join an indefinitely hung call.
          timeoutMs: SERVER_FETCH_TIMEOUT_MS,
          expected: host.identity
        })
      const fetched =
        mode === 'coarse'
          ? await fetchServerWorktreeSnapshot(
              host.environmentId,
              call,
              held?.fence === fence ? held : null
            )
          : await fetchServerWorktreeRows(host.environmentId, call)
      if (!fetched) {
        return undefined
      }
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
