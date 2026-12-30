// Mirror relay-contract AssignmentResponse.alternateCellUrls: at most two origins.
const RELAY_MAX_ALTERNATE_CELL_URLS = 2

const DNS_NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/

function isPublicDnsName(hostname: string): boolean {
  return DNS_NAME.test(hostname) && !hostname.endsWith('.localhost')
}

export function isAllowedRelayOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    const loopback =
      url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]'
    return (
      url.origin === value && (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
    )
  } catch {
    return false
  }
}

export function isCanonicalHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value
  } catch {
    return false
  }
}

// Drop entries that are invalid, duplicate, or equal to cellUrl instead of failing the answer.
export function relayAlternateCellUrls(value: unknown, cellUrl: string): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const kept: string[] = []
  for (const entry of value.slice(0, RELAY_MAX_ALTERNATE_CELL_URLS)) {
    if (
      typeof entry === 'string' &&
      entry.length <= 2048 &&
      entry !== cellUrl &&
      !kept.includes(entry) &&
      isCanonicalHttpsOrigin(entry)
    ) {
      kept.push(entry)
    }
  }
  return kept.length > 0 ? kept : undefined
}

// The director's answer alone must not choose where the cloud access token goes: authOrigin has to
// be a DNS name under the configured director host (never an IP, loopback, port, or other domain).
function isAuthOriginUnderDirector(authOrigin: string, directorUrl: string): boolean {
  const url = new URL(authOrigin)
  const directorHost = new URL(directorUrl).hostname
  return (
    url.port === '' &&
    isPublicDnsName(directorHost) &&
    isPublicDnsName(url.hostname) &&
    url.hostname.endsWith(`.${directorHost}`)
  )
}

// Keep authOrigin only when it is a canonical https origin this assignment already connects to.
export function relayAuthOrigin(
  value: unknown,
  assignment: { cellUrl: string; alternateCellUrls: string[] | undefined },
  directorUrl: string
): string | undefined {
  if (
    typeof value !== 'string' ||
    !isCanonicalHttpsOrigin(value) ||
    !isAuthOriginUnderDirector(value, directorUrl)
  ) {
    return undefined
  }
  return value === assignment.cellUrl || assignment.alternateCellUrls?.includes(value)
    ? value
    : undefined
}
