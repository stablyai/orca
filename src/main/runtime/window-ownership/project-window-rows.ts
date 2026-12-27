import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { MobileDesktopRelayHosts } from '../mobile-desktop-relay/mobile-desktop-relay-hosts'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WindowOwnershipService } from './window-ownership'

// Window-owned sidebars leave main without the rows needed to resolve project membership.
export function watchProjectWindowRows(
  ownership: WindowOwnershipService,
  rows: PairedServerRowsProducer,
  hosts: MobileDesktopRelayHosts
): () => void {
  let environments = new Set<string>()
  let detach: (() => void) | undefined
  const sync = (): void => {
    const next = new Set<string>()
    for (const entry of ownership.claimsSnapshot().claims) {
      for (const claim of entry.claims) {
        if (claim.kind !== 'project') {
          continue
        }
        const host = parseExecutionHostId(claim.hostId)
        if (host?.kind === 'runtime') {
          next.add(host.environmentId)
        }
      }
    }
    if (next.size === environments.size && [...next].every((id) => environments.has(id))) {
      return
    }
    environments = next
    if (next.size === 0) {
      detach?.()
      detach = undefined
    } else if (detach) {
      void rows
        .sync()
        .catch((error: unknown) =>
          console.warn('[window-ownership] could not list project hosts', error)
        )
    } else {
      detach = rows.attach({
        ...hosts,
        list: async () => {
          const listing = await hosts.list()
          return {
            ...listing,
            environments: listing.environments.filter(({ id }) => environments.has(id))
          }
        }
      })
    }
  }
  const stop = ownership.onStateChanged(sync)
  sync()
  return () => {
    stop()
    detach?.()
  }
}
