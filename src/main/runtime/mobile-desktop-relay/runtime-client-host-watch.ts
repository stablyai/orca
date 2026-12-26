import type { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { RelayedClientRefusal } from '../../../shared/remote-runtime/relay/relayed-client-audience'
import {
  UnreadableRelayedDevicesError,
  unreadableRelayedDevicesMessage,
  type DelegatedPhoneGrantCache
} from './delegated-phone-grant-cache'
import type { RelayedRuntimeClients } from './relayed-runtime-clients'
import { relayedGrantOf, type DelegatedPhoneGrant } from './delegated-phone-grants'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import {
  linkKey,
  relayedClientAudience,
  relayedPhoneKey,
  unavailable,
  type RelayLink
} from './mobile-desktop-relay-link'
import { RelayedAccessRefusal, RELAYED_HOSTS_UNREADABLE } from './relayed-access-refusal'

const NOT_OWN_WSL_HOST = 'Only this computer’s own WSL hosts are relayed to paired clients.'

/** Keeps paired desktop/web clients on this desktop's own WSL hosts: checked at admission, again
 *  at open, and every live link is cut once its host is hidden or removed. */
export class RuntimeClientHostWatch {
  private readonly stop: () => void
  private checking = false
  private checkAgain = false

  private readonly hosts: MobileDesktopRelayHosts

  constructor(
    private readonly options: {
      hosts: MobileDesktopRelayHosts
      runtimeClients?: RelayedRuntimeClients
    },
    private readonly links: ReadonlyMap<string, RelayLink>,
    private readonly grants: DelegatedPhoneGrantCache,
    private readonly end: (link: RelayLink, error: RemoteRuntimeClientError) => void
  ) {
    const { hosts } = options
    this.hosts = hosts
    const recheck = () => void this.recheck()
    const stops = [hosts.onStatusChanged(recheck), hosts.onCatalogChanged?.(recheck)]
    this.stop = () => stops.forEach((stop) => stop?.())
  }

  dispose(): void {
    this.stop()
  }

  /** False on a host with no WSL hosts of its own (orcad): no client is ever relayed from it. */
  get relaysRuntimeClients(): boolean {
    return this.hosts.isOwnWslHost !== undefined
  }

  /** A client's last connection closed: the host drops its child at the next sync, now. */
  connectionClosed(connectionId: string): void {
    if (this.options.runtimeClients?.dropConnection(connectionId)) {
      this.grants.phonesChanged()
    }
  }

  /** A client's live link passed the full check when it opened (and is cut when that changes),
   *  so per-call admission reads the host list only before its first link. Rejects, retryably,
   *  while that list can't be read. */
  owns(environmentId: string, connectionId?: string): Promise<boolean> {
    const link = connectionId ? this.links.get(linkKey(connectionId, environmentId)) : undefined
    return link?.phone.delegatedScope === 'runtime'
      ? Promise.resolve(true)
      : this.read(environmentId)
  }

  /** The grant a link opens with, after a runtime client's host is checked once more. */
  async grantForOpen(
    link: RelayLink,
    host: MobileDesktopRelayHost,
    isCurrent: () => boolean
  ): Promise<{ grant: DelegatedPhoneGrant; refused: Set<string> }> {
    const { phone } = link
    if (
      phone.delegatedScope === 'runtime' &&
      !(await link.setup.within(this.read(host.environmentId)))
    ) {
      throw new RelayedAccessRefusal(NOT_OWN_WSL_HOST)
    }
    // One budget covers the whole open, so a phone's open still answers in time.
    const synced = await link.setup
      .within(this.grants.get(host, relayedPhoneKey(phone)))
      .catch((error: unknown) => {
        // One sync serves every client: its refusal is worded here for the one that asked.
        const audience = relayedClientAudience(phone)
        if (audience === 'phone') {
          throw error
        }
        if (error instanceof UnreadableRelayedDevicesError) {
          throw new UnreadableRelayedDevicesError(unreadableRelayedDevicesMessage(audience))
        }
        // The host refused the sync's own reads (stopped since the link's prepare, say).
        throw error instanceof RelayedClientRefusal ? error.wordedFor(audience) : error
      })
    // Sync can outlive phone departure or server retirement; never open a stale link.
    if (synced.kind === 'ready' && !isCurrent()) {
      throw unavailable('The relayed request was cancelled.')
    }
    return relayedGrantOf(synced, phone)
  }

  private async read(environmentId: string): Promise<boolean> {
    try {
      return (await this.hosts.isOwnWslHost?.(environmentId)) ?? false
    } catch {
      throw unavailable(RELAYED_HOSTS_UNREADABLE)
    }
  }

  private async refusalFor(environmentId: string): Promise<RemoteRuntimeClientError | null> {
    return this.read(environmentId).then(
      (own) => (own ? null : new RelayedAccessRefusal(NOT_OWN_WSL_HOST)),
      (error: RemoteRuntimeClientError) => error
    )
  }

  // One pass at a time; a trigger during it runs one more pass after.
  private async recheck(): Promise<void> {
    if (this.checking) {
      this.checkAgain = true
      return
    }
    this.checking = true
    try {
      do {
        this.checkAgain = false
        for (const link of this.links.values()) {
          const refusal =
            link.phone.delegatedScope === 'runtime'
              ? await this.refusalFor(link.environmentId)
              : null
          if (refusal) {
            this.end(link, refusal)
          }
        }
      } while (this.checkAgain)
    } finally {
      this.checking = false
    }
  }
}
