import { isTailscaleEndpoint } from '../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'
import { isLocalNetworkEndpoint } from '../transport/hosts/host-direct-routes'
import type { StoredHostProfile } from './host-profile'

const NO_CANDIDATES: readonly string[] = []

export type HostDirectEndpointFields = Pick<StoredHostProfile, 'endpoint' | 'directEndpointOrigin'>

export function advertisedLanEndpoints(
  endpoints: readonly string[],
  previous: string | null
): string[] {
  const candidates = [...new Set(endpoints)].filter(isLocalNetworkEndpoint)
  if (!previous) {
    return candidates
  }
  return candidates.includes(previous)
    ? [previous, ...candidates.filter((address) => address !== previous)]
    : nearestFirst(previous, candidates)
}

/** A saved endpoint becomes the desktop's to move once the desktop lists it as one of its own addresses. */
export function directEndpointListedByHost(
  row: HostDirectEndpointFields,
  endpoints: readonly string[]
): boolean {
  return row.directEndpointOrigin === undefined && endpoints.includes(row.endpoint)
}

/**
 * Where to try the desktop, in order, when it no longer lists a saved endpoint it once listed. Only the
 * desktop can say an address is no longer its own; a still-listed endpoint is kept even when it prefers
 * another. Candidates are dialed, never saved, until the phone authenticates at one: an address that
 * left for a moment (Wi-Fi reconnect, Tailscale restart) must not strand the row elsewhere.
 *
 * `crossPaths` is for a phone on Relay, where the saved endpoint may or may not answer: the desktop's
 * addresses on the other path (Tailscale for a LAN row, LAN for a Tailscale row) are tried too. A
 * still-listed row is re-dialed first, so a saved address that still answers is kept.
 */
export function directEndpointCandidates(
  row: HostDirectEndpointFields,
  endpoints: readonly string[],
  options: { crossPaths?: boolean } = {}
): readonly string[] {
  const listed = endpoints.includes(row.endpoint)
  if (
    row.directEndpointOrigin !== 'host' ||
    endpoints.length === 0 ||
    (listed && !options.crossPaths)
  ) {
    return NO_CANDIDATES
  }
  const tailscale = isTailscaleEndpoint(row.endpoint)
  // The same address on two interfaces is one dial.
  const unique = [...new Set(endpoints)]
  const sameKind = listed
    ? [row.endpoint]
    : nearestFirst(
        row.endpoint,
        unique.filter((candidate) => isTailscaleEndpoint(candidate) === tailscale)
      )
  if (!options.crossPaths) {
    return sameKind
  }
  const otherKind = unique.filter((candidate) => isTailscaleEndpoint(candidate) !== tailscale)
  // An unlisted Tailscale row's replacements trail LAN: the phone's Tailscale may be off too.
  return listed || !tailscale ? [...sameKind, ...otherKind] : [...otherKind, ...sameKind]
}

// On a multi-homed desktop, the address nearest the old one (a DHCP move stays in its subnet) is
// the one this phone most likely reaches; the stable sort keeps the desktop's order on ties.
function nearestFirst(saved: string, candidates: readonly string[]): string[] {
  return candidates
    .map((candidate) => ({ candidate, shared: sharedAddressSegments(saved, candidate) }))
    .sort((a, b) => b.shared - a.shared)
    .map(({ candidate }) => candidate)
}

function sharedAddressSegments(a: string, b: string): number {
  const segments = (endpoint: string): string[] => {
    try {
      return new URL(endpoint).hostname.replace(/^\[|\]$/g, '').split(/[.:]/)
    } catch {
      return []
    }
  }
  const left = segments(a)
  const right = segments(b)
  let shared = 0
  while (shared < left.length && left[shared] === right[shared]) {
    shared += 1
  }
  return shared
}
