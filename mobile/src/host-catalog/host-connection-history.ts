import { updateAddresses } from './host-addresses'
import { mutateStoredHosts } from './host-list-mutation-queue'

export async function updateLastConnected(hostId: string): Promise<void> {
  try {
    await mutateStoredHosts((hosts) => {
      const index = hosts.findIndex((h) => h.id === hostId)
      if (index === -1) {
        return hosts
      }
      const next = hosts.slice()
      next[index] = { ...next[index]!, lastConnected: Date.now() }
      return next
    })
  } catch {
    // Swallow bookkeeping failures because void callers cannot catch them.
  }
}

export async function recordDirectConnection(
  hostId: string,
  publicKeyB64: string,
  endpoint: string,
  at: number
): Promise<void> {
  try {
    await mutateStoredHosts((hosts) => {
      const index = hosts.findIndex(
        (host) => host.id === hostId && host.publicKeyB64 === publicKeyB64
      )
      const current = hosts[index]
      if (!current) {
        return hosts
      }
      const next = hosts.slice()
      next[index] = { ...current, addresses: updateAddresses(current.addresses, { endpoint, at }) }
      return next
    })
  } catch {
    // Losing history must not interrupt an authenticated connection.
  }
}
