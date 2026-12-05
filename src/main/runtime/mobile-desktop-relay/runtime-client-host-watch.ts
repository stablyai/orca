import type { DelegatedPhoneGrantCache } from './delegated-phone-grant-cache'
import { relayedGrantOf, type DelegatedPhoneGrant } from './delegated-phone-grants'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { linkKey, relayedPhoneKey, unavailable, type RelayLink } from './mobile-desktop-relay-link'

const NOT_OWN_WSL_HOST = 'Only this computer’s own WSL hosts are relayed to paired clients.'

/** Keeps paired desktop/web clients on this desktop's own WSL hosts: checked at admission, again
 *  at open, and every live link is cut once its host is hidden or removed. */
export class RuntimeClientHostWatch {
  private readonly stop: () => void
  private checking = false
  private checkAgain = false

  constructor(
    private readonly hosts: MobileDesktopRelayHosts,
    private readonly links: ReadonlyMap<string, RelayLink>,
    private readonly end: (link: RelayLink, message: string) => void
  ) {
    const recheck = () => void this.recheck()
    const stops = [hosts.onStatusChanged(recheck), hosts.onCatalogChanged?.(recheck)]
    this.stop = () => stops.forEach((stop) => stop?.())
  }

  dispose(): void {
    this.stop()
  }

  /** A client's live link passed the full check when it opened (and is cut when that changes),
   *  so per-call admission reads the host list only before its first link. */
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
    grants: DelegatedPhoneGrantCache,
    isCurrent: () => boolean
  ): Promise<{ grant: DelegatedPhoneGrant; refused: Set<string> }> {
    const { phone } = link
    if (
      phone.delegatedScope === 'runtime' &&
      !(await link.setup.within(this.read(host.environmentId)))
    ) {
      throw unavailable(NOT_OWN_WSL_HOST)
    }
    // One budget covers the whole open, so a phone's open still answers in time.
    const synced = await link.setup.within(grants.get(host, relayedPhoneKey(phone)))
    // Sync can outlive phone departure or server retirement; never open a stale link.
    if (synced.kind === 'ready' && !isCurrent()) {
      throw unavailable('The relayed request was cancelled.')
    }
    return relayedGrantOf(synced, phone)
  }

  private read(environmentId: string): Promise<boolean> {
    return this.hosts.isOwnWslHost?.(environmentId).catch(() => false) ?? Promise.resolve(false)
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
          if (link.phone.delegatedScope === 'runtime' && !(await this.read(link.environmentId))) {
            this.end(link, NOT_OWN_WSL_HOST)
          }
        }
      } while (this.checkAgain)
    } finally {
      this.checking = false
    }
  }
}
