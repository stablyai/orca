import type { MobileRelayServerWorktreeRow } from '../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type {
  MobileDesktopRelayHostListing,
  MobileDesktopRelayHostWatch
} from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { PairedServerCatalog } from '../../../../shared/sidebar-list/catalog/sidebar-project-catalog'
export type ServerEntry = {
  environmentId: string
  fence: string
  identity: Pick<MobileDesktopRelayHostListing, 'pairingRevision' | 'runtimeId'>
  inContact: boolean
  /** Moves on every contact change, so an answer can tell it predates a gap. */
  contactGeneration: number
  /** Null until a fetch under this pairing answered. */
  rows: MobileRelayServerWorktreeRow[] | null
  /** performance.now() when the fetch behind rows was sent; null with them. */
  rowsSentAt: number | null
  /** The rows are the server's answer since it last came into contact; else unverifiable. */
  confirmed: boolean
  /** Its repos and project groups as last fetched under this pairing; null until one answered. */
  catalog: PairedServerCatalog | null
  /** A catalog change may have gone unread: set on contact and on a catalog change event. */
  catalogStale: boolean
  watch: MobileDesktopRelayHostWatch | null
  watchSetup: object | null
  refreshing: Promise<void> | null
  refreshAgain: boolean
}

export function newPairedServerEntry(
  environmentId: string,
  fence: string,
  identity: ServerEntry['identity']
): ServerEntry {
  return {
    environmentId,
    fence,
    identity,
    inContact: false,
    contactGeneration: 0,
    rows: null,
    rowsSentAt: null,
    confirmed: false,
    catalog: null,
    catalogStale: true,
    watch: null,
    watchSetup: null,
    refreshing: null,
    refreshAgain: false
  }
}

export function refreshInContactPairedServers(
  servers: ReadonlyMap<string, ServerEntry>,
  hasDemand: () => boolean,
  refresh: (environmentId: string) => void
): void {
  if (!hasDemand()) {
    return
  }
  for (const entry of servers.values()) {
    if (entry.inContact) {
      refresh(entry.environmentId)
    }
  }
}

export function syncPairedServerFallbackTimer(
  current: ReturnType<typeof setInterval> | null,
  attached: boolean,
  servers: ReadonlyMap<string, ServerEntry>,
  startTimer: () => ReturnType<typeof setInterval>
): ReturnType<typeof setInterval> | null {
  const active = attached && [...servers.values()].some((entry) => entry.inContact)
  if (!active) {
    if (current) {
      clearInterval(current)
    }
    return null
  }
  if (current) {
    return current
  }
  const timer = startTimer()
  timer.unref?.()
  return timer
}
