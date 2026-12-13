import type { ServerEntry } from './paired-server-rows-state'
import type {
  MobileDesktopRelayCallOptions,
  MobileDesktopRelayHosts
} from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import {
  fetchServerWorktreeRows,
  type FetchedServerWorktreeRows
} from '../../mobile-desktop-relay/server-worktree-fetch'
import type { ServerReadsInParts } from '../../mobile-desktop-relay/server-reads-in-parts'
import type { PairedServerCatalog } from '../../../../shared/sidebar-list/catalog/sidebar-project-catalog'
import { fetchPairedServerCatalog } from '../../../../shared/sidebar-list/catalog/paired-server-catalog'

/** A server's rows, read in parts when large, and its catalog when stale; null for either that did not answer. */
export async function fetchPairedServerEntry(
  hosts: MobileDesktopRelayHosts,
  reads: ServerReadsInParts,
  entry: ServerEntry
): Promise<{
  fetched: FetchedServerWorktreeRows | null
  catalog: PairedServerCatalog | null
  readCatalog: boolean
}> {
  const call = async (method: string, params?: unknown, options?: MobileDesktopRelayCallOptions) =>
    hosts.call({ environmentId: entry.environmentId }, method, params, {
      // Readers consume cached rows, so use the normal transport deadline to accept slow answers while bounding hung calls.
      expected: entry.identity,
      ...options,
      // Read on contact, ready or a change, never by a person: never a wake of an idle-stopped host.
      background: true
    })
  // Only on contact, ready, a replay or reposChanged, which every catalog write announces.
  const readCatalog = entry.catalogStale
  entry.catalogStale = false
  const [fetched, catalog] = await Promise.all([
    // An unreachable server keeps its last rows.
    fetchServerWorktreeRows(entry.environmentId, reads.forServer(entry.environmentId, call)),
    readCatalog
      ? fetchPairedServerCatalog(entry.environmentId, call, entry.catalog).catch(() => null)
      : null
  ])
  return { fetched, catalog, readCatalog }
}
