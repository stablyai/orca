import { z } from 'zod'
import { classifyRemotePairingHostname } from '../../../src/shared/remote-runtime/pairing/remote-pairing-address'
import { salvagedOptional } from '../../../src/shared/validation/zod-salvage'

/** How a saved address reaches the computer; ordered LAN first when a list is first built. */
export type HostEndpointKind = 'lan' | 'tailscale' | 'custom'

export type HostEndpoint = {
  address: string
  kind: HostEndpointKind
  /** Optional user-facing name for the route, e.g. "Home Wi-Fi". */
  label?: string
}

export const HOST_ENDPOINT_LIMIT = 8

export const HostEndpointKindSchema = z.enum(['lan', 'tailscale', 'custom'])

export const HostEndpointSchema = z.object({
  address: z.string().min(1).max(2048),
  kind: HostEndpointKindSchema,
  label: salvagedOptional('label', z.string().min(1).max(64)).optional()
})

export const HOST_ENDPOINT_KIND_PRIORITY: Readonly<Record<HostEndpointKind, number>> = {
  lan: 0,
  tailscale: 1,
  custom: 2
}

/** Infer the route kind from the address, so a typed endpoint needs no separate choice. */
export function classifyHostEndpointKind(endpoint: string): HostEndpointKind {
  try {
    const hostname = new URL(endpoint).hostname.toLowerCase()
    // mDNS names are resolved on the local link even though they are not private IPs.
    if (hostname.endsWith('.local')) {
      return 'lan'
    }
    const kind = classifyRemotePairingHostname(hostname)
    return kind === 'tailscale'
      ? 'tailscale'
      : kind === 'lan' || kind === 'loopback'
        ? 'lan'
        : 'custom'
  } catch {
    return 'custom'
  }
}

/** Trim, drop empty/duplicate addresses, and cap a persisted list. */
export function normalizeHostEndpoints(endpoints: readonly HostEndpoint[]): HostEndpoint[] {
  const seen = new Set<string>()
  const normalized: HostEndpoint[] = []
  for (const endpoint of endpoints) {
    const address = endpoint.address.trim()
    if (!address || seen.has(address)) {
      continue
    }
    seen.add(address)
    const label = endpoint.label?.trim()
    normalized.push({
      address,
      kind: endpoint.kind,
      ...(label ? { label } : {})
    })
    if (normalized.length === HOST_ENDPOINT_LIMIT) {
      break
    }
  }
  return normalized
}

type EndpointFields = { endpoint: string; endpoints?: HostEndpoint[] }

/**
 * The ordered addresses a host can be reached at. Rows saved before endpoints existed hold one address;
 * `endpoint` is always the active primary, so it leads even if a persisted list drifted.
 */
export function hostEndpoints(host: EndpointFields): HostEndpoint[] {
  const stored = host.endpoints ?? []
  const known = stored.find((endpoint) => endpoint.address === host.endpoint)
  return normalizeHostEndpoints([
    {
      address: host.endpoint,
      kind: known?.kind ?? classifyHostEndpointKind(host.endpoint),
      ...(known?.label ? { label: known.label } : {})
    },
    ...stored.filter((endpoint) => endpoint.address !== host.endpoint)
  ])
}

/** Save a primary address without losing the routes that already worked. */
export function replacePrimaryHostEndpoint<T extends EndpointFields>(host: T, endpoint: string): T {
  const current = hostEndpoints(host)
  const known = current.find((candidate) => candidate.address === endpoint)
  const next = known
    ? [known, ...current.filter((candidate) => candidate.address !== endpoint)]
    : [{ address: endpoint, kind: classifyHostEndpointKind(endpoint) }, ...current.slice(1)]
  return withPrimaryHostEndpoint(host, next)
}

/** Make the first endpoint active; the rest stay available as fallbacks. */
export function withPrimaryHostEndpoint<T extends EndpointFields>(
  host: T,
  endpoints: readonly HostEndpoint[]
): T {
  const normalized = normalizeHostEndpoints(endpoints)
  const primary = normalized[0]
  if (!primary) {
    return host
  }
  return { ...host, endpoint: primary.address, endpoints: normalized }
}

/** A newly paired address joins the saved routes; the current primary keeps its place. */
export function mergePairedHostEndpoint(host: EndpointFields, endpoint: string): HostEndpoint[] {
  const current = hostEndpoints(host)
  if (current.some((candidate) => candidate.address === endpoint)) {
    return current
  }
  // Pairing proved this address reachable now, so make room for it instead of losing it to the cap.
  const kept =
    current.length >= HOST_ENDPOINT_LIMIT ? current.slice(0, HOST_ENDPOINT_LIMIT - 1) : current
  return appendHostEndpoint({ endpoint: kept[0]!.address, endpoints: kept }, endpoint)
}

/**
 * Keep the existing host's primary and its address ownership when pairing adds a route.
 * The incoming profile is the freshly proven one; only the route list and origin come from the old row.
 */
export function mergePairedHostProfile<
  T extends EndpointFields & { directEndpointOrigin?: 'host' | 'manual' }
>(incoming: T, existing: T): T {
  const origin = existing.directEndpointOrigin
  return withPrimaryHostEndpoint(
    { ...incoming, ...(origin !== undefined ? { directEndpointOrigin: origin } : {}) },
    mergePairedHostEndpoint(existing, incoming.endpoint)
  )
}

/** Edit Host's route edits: a full list replaces the saved routes, a typed address becomes primary. */
export type HostEndpointEdits = {
  endpoint?: string
  /** Full ordered list, primary first; replaces the saved list and makes its head active. */
  endpoints?: readonly HostEndpoint[]
}

/** Apply Edit Host's route edits; any explicit address makes the route the user's, not the desktop's. */
export function withHostEndpointEdits<
  T extends EndpointFields & { directEndpointOrigin?: 'host' | 'manual' }
>(host: T, edits: HostEndpointEdits): T {
  if (edits.endpoints === undefined && edits.endpoint === undefined) {
    return host
  }
  const listed =
    edits.endpoints === undefined ? host : withPrimaryHostEndpoint(host, edits.endpoints)
  const updated =
    edits.endpoint === undefined ? listed : replacePrimaryHostEndpoint(listed, edits.endpoint)
  // A typed address is the user's, even if it matches the saved one; the desktop never rewrites it.
  return { ...updated, directEndpointOrigin: 'manual' }
}

/** Insert by route kind after the active address, keeping the existing primary. */
export function appendHostEndpoint(
  host: EndpointFields,
  endpoint: string,
  kind = classifyHostEndpointKind(endpoint)
): HostEndpoint[] {
  const current = hostEndpoints(host)
  if (current.some((candidate) => candidate.address === endpoint)) {
    return current
  }
  const priority = HOST_ENDPOINT_KIND_PRIORITY[kind]
  const insertAt = current.findIndex(
    (candidate, index) => index > 0 && HOST_ENDPOINT_KIND_PRIORITY[candidate.kind] > priority
  )
  const next = current.slice()
  next.splice(insertAt === -1 ? next.length : insertAt, 0, { address: endpoint, kind })
  return normalizeHostEndpoints(next)
}
