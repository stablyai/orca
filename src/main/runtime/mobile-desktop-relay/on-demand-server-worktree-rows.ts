import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import {
  SERVER_FETCH_TIMEOUT_MS,
  fetchServerWorktreeRows,
  type FetchedServerWorktreeRows
} from './server-worktree-fetch'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import type { ServerWorktreeRows } from './mobile-relay-host-catalog'
import {
  describeRelayHost,
  relayHostFence,
  type DescribedRelayHost
} from './mobile-relay-host-descriptions'

type CachedServerWorktrees = FetchedServerWorktreeRows & { fence: string }

/** Fetch only on phone requests; preserve last-known rows between them. */
export class OnDemandServerWorktreeRows implements ServerWorktreeRows {
  private readonly cached = new Map<string, CachedServerWorktrees>()
  // Identity-scoped fetches prevent re-pairing from joining old-server work.
  private readonly refreshing = new Map<string, Promise<MobileDesktopRelayListing | undefined>>()

  constructor(private readonly hosts: MobileDesktopRelayHosts) {}

  // Disconnects retain rows; prune only removed servers when syncing.
  async sync(listing?: MobileDesktopRelayListing): Promise<void> {
    const resolved = listing ?? (await this.hosts.list())
    const configured = new Set(resolved.environments.map((environment) => environment.id))
    for (const environmentId of this.cached.keys()) {
      if (!configured.has(environmentId)) {
        this.cached.delete(environmentId)
      }
    }
  }

  async refresh(
    environmentId: string,
    describedHost?: DescribedRelayHost
  ): Promise<MobileDesktopRelayListing | undefined> {
    const host = describedHost ?? describeRelayHost(await this.hosts.list(), environmentId)
    if (!host) {
      return undefined
    }
    const key = `${host.environmentId}\0${relayHostFence(host.identity)}`
    const inFlight = this.refreshing.get(key)
    if (inFlight) {
      return inFlight
    }
    const refresh = this.fetchAsDesktop(host).finally(() => this.refreshing.delete(key))
    this.refreshing.set(key, refresh)
    return refresh
  }

  rows(environmentId: string, fence: string): readonly MobileRelayServerWorktreeRow[] | null {
    const cached = this.cached.get(environmentId)
    return cached && cached.fence === fence ? cached.rows : null
  }

  sentAt(environmentId: string, fence: string): number | null {
    const cached = this.cached.get(environmentId)
    return cached && cached.fence === fence ? cached.sentAt : null
  }

  private async fetchAsDesktop(
    host: DescribedRelayHost
  ): Promise<MobileDesktopRelayListing | undefined> {
    try {
      const fetched = await fetchServerWorktreeRows(host.environmentId, (method, params) =>
        this.hosts.call(host, method, params, {
          // Bound the transport too, so the next poll cannot join an indefinitely hung call.
          timeoutMs: SERVER_FETCH_TIMEOUT_MS,
          expected: host.identity
        })
      )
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
      this.cached.set(host.environmentId, {
        // Capture identity before dispatch; transport checks cannot see later re-pairing.
        fence: relayHostFence(host.identity),
        ...fetched
      })
      return postListing
    } catch {
      return undefined
    }
  }
}
