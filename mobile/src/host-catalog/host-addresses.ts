import type { HostProfile, StoredHostProfile } from './host-profile'

export type HostAddress = {
  address: string
  lastConnected: number | null
  pinned: boolean
}

export type HostEdits = {
  personalName?: string | null
  /** null opts back into desktop address updates, omitted leaves the current choice alone. */
  endpoint?: string | null
  pins?: ReadonlyMap<string, boolean>
}

// Keep routes, query parameters and credentials out of address history.
export function directAddress(endpoint: string): string | null {
  try {
    const url = new URL(endpoint)
    if (!url.hostname || (url.protocol !== 'ws:' && url.protocol !== 'wss:')) {
      return null
    }
    const port = url.port || (url.protocol === 'wss:' ? '443' : '80')
    const hostname =
      url.hostname.includes(':') && !url.hostname.startsWith('[')
        ? `[${url.hostname}]`
        : url.hostname
    return `${url.protocol}//${hostname}:${port}`
  } catch {
    return null
  }
}

export function updateAddresses(
  history: readonly HostAddress[] = [],
  connection?: { endpoint: string; at: number },
  pins?: ReadonlyMap<string, boolean>
): HostAddress[] {
  const entries = new Map(history.map((entry) => [entry.address, entry]))
  if (connection) {
    const address = directAddress(connection.endpoint)
    if (address) {
      const previous = entries.get(address)
      entries.set(address, {
        address,
        lastConnected: Math.max(previous?.lastConnected ?? 0, connection.at),
        pinned: previous?.pinned ?? false
      })
    }
  }
  for (const [address, pinned] of pins ?? []) {
    const lastConnected = entries.get(address)?.lastConnected ?? null
    if (!pinned && lastConnected === null) {
      entries.delete(address)
    } else {
      entries.set(address, { address, lastConnected, pinned })
    }
  }
  return [...entries.values()]
}

export function withAddressEdits(
  current: StoredHostProfile,
  { endpoint, pins }: HostEdits
): StoredHostProfile {
  const updated = { ...current }
  if (endpoint === null) {
    updated.directEndpointOrigin = 'host'
  } else if (endpoint !== undefined) {
    // A different address may reach a clone. Wait for its own status.get.
    if (endpoint !== current.endpoint) {
      delete updated.lastKnownInstallationId
    }
    updated.endpoint = endpoint
    updated.directEndpointOrigin = 'manual'
  }
  if (pins?.size) {
    updated.addresses = updateAddresses(current.addresses, undefined, pins)
  }
  return updated
}

const HISTORY_LIMIT = 50
const PREVIEW_LIMIT = 3

function byRecency(a: HostAddress, b: HostAddress): number {
  return (b.lastConnected ?? 0) - (a.lastConnected ?? 0)
}

export function limitHostAddresses(host: StoredHostProfile): StoredHostProfile {
  if (!host.addresses || host.addresses.length <= HISTORY_LIMIT) {
    return host
  }
  const history = host.addresses.filter((item) => !item.pinned)
  if (history.length <= HISTORY_LIMIT) {
    return host
  }
  const saved = directAddress(host.endpoint)
  // Reserve one of the 50 slots for a saved address even when it hasn't worked recently.
  history.sort(
    (a, b) => Number(b.address === saved) - Number(a.address === saved) || byRecency(a, b)
  )
  const keep = new Set(history.slice(0, HISTORY_LIMIT))
  return { ...host, addresses: host.addresses.filter((item) => item.pinned || keep.has(item)) }
}

export function addressChoices(host: Pick<HostProfile, 'endpoint' | 'addresses'>) {
  const saved = directAddress(host.endpoint)
  const entries = new Map(host.addresses?.map((item) => [item.address, item]))
  if (saved && !entries.has(saved)) {
    entries.set(saved, { address: saved, lastConnected: null, pinned: false })
  }
  const sorted = [...entries.values()].sort(byRecency)
  const pinned = sorted.filter((item) => item.pinned)
  const recent = sorted.filter((item) => !item.pinned)
  const visible = (item: HostAddress, index: number) =>
    index < PREVIEW_LIMIT || item.address === saved
  return {
    all: [...pinned, ...recent],
    pinned,
    pinnedPreview: pinned.filter(visible),
    recentPreview: recent.filter(visible)
  }
}
