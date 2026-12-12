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
  afterCommit: Set<() => void>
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
    rowsReceivedAt: null,
    confirmed: false,
    catalog: null,
    catalogStale: true,
    watch: null,
    watchSetup: null,
    refreshing: null,
    refreshAgain: false,
    afterCommit: new Set()
  }
}

export function releaseEntryCommitWaiters(entry: ServerEntry): void {
  const pending = [...entry.afterCommit]
  entry.afterCommit.clear()
  for (const resolve of pending) {
    resolve()
  }
}

export function waitForEntryCommit(
  entry: ServerEntry | undefined,
  refresh: Promise<unknown>
): Promise<void> {
  if (!entry) {
    return refresh.then(
      () => undefined,
      () => undefined
    )
  }
  return new Promise((resolve) => {
    const finish = (): void => {
      entry.afterCommit.delete(finish)
      resolve()
    }
    entry.afterCommit.add(finish)
    refresh.then(finish, finish)
  })
}

export async function fetchEntryUntilCurrent(
  entry: ServerEntry,
  isCurrent: () => boolean,
  fetchOnce: () => Promise<boolean>
): Promise<void> {
  try {
    let continueLoop = false
    do {
      entry.refreshAgain = false
      const stored = await fetchOnce()
      continueLoop = entry.refreshAgain && isCurrent()
      if (stored || !continueLoop) {
        releaseEntryCommitWaiters(entry)
      }
    } while (continueLoop)
  } finally {
    releaseEntryCommitWaiters(entry)
  }
}
