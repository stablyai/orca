import type { MobileRelayServerWorktreeRow } from '../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type {
  MobileDesktopRelayHostListing,
  MobileDesktopRelayHostWatch
} from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import { relayHostFence } from '../../mobile-desktop-relay/mobile-relay-host-descriptions'
import type { RowsRefresh } from '../../mobile-desktop-relay/mobile-relay-host-rows-reads'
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
  /** What an earlier server process under this pairing last answered; shown until rows are set. */
  priorRows: MobileRelayServerWorktreeRow[] | null
  /** performance.now() when the fetch behind rows was sent; null with them. */
  rowsSentAt: number | null
  /** performance.now() when the fetch behind rows landed; null with them. */
  rowsReceivedAt: number | null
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
  /** What the next fetch that ends the wait published, shared by every refresh that joined since the last. */
  published: PromiseWithResolvers<RowsRefresh> | null
}

export function newPairedServerEntry(
  { environmentId, identity }: Pick<ServerEntry, 'environmentId' | 'identity'>,
  replaced: ServerEntry | undefined
): ServerEntry {
  return {
    environmentId,
    fence: relayHostFence(identity),
    identity,
    inContact: false,
    contactGeneration: 0,
    rows: null,
    priorRows:
      replaced?.identity.pairingRevision === identity.pairingRevision
        ? (replaced.rows ?? replaced.priorRows)
        : null,
    rowsSentAt: null,
    rowsReceivedAt: null,
    confirmed: false,
    catalog: null,
    catalogStale: true,
    watch: null,
    watchSetup: null,
    refreshing: null,
    refreshAgain: false,
    published: null
  }
}

/** Settles every refresh that joined since the last publication. */
export function publishRefresh(
  entry: ServerEntry,
  stored: boolean,
  listing?: RowsRefresh['listing']
): void {
  entry.published?.resolve(listing ? { published: stored, listing } : { published: stored })
  entry.published = null
}
