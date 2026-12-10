const SCOPED_ALTERNATIVES =
  'Delete specific cookies with Network.deleteCookies (name plus domain or url), or clear one site with Storage.clearDataForOrigin and its http(s) origin.'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function includesCookies(storageTypes: unknown): boolean {
  if (typeof storageTypes !== 'string') {
    return true
  }
  return storageTypes
    .split(',')
    .map((type) => type.trim().toLowerCase())
    .some((type) => type === 'cookies' || type === 'all')
}

// Chromium drops the cookie host filter when the origin has no host it recognizes (file:, data:,
// about:, custom schemes), so those "origin" clears delete every cookie in the profile.
function isWebOriginWithHost(origin: unknown): boolean {
  if (typeof origin !== 'string') {
    return false
  }
  try {
    const url = new URL(origin)
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
  } catch {
    return false
  }
}

function refusal(method: string, why: string): string {
  return `Orca does not let agents run ${method}${why}: it would sign the user out of every site in this browser profile. ${SCOPED_ALTERNATIVES}`
}

function refuseWipe(method: string, args: Record<string, unknown>): string | null {
  switch (method) {
    case 'Network.clearBrowserCookies':
    case 'Storage.clearCookies':
      return refusal(method, '')
    case 'Storage.clearDataForOrigin':
      return includesCookies(args.storageTypes) && !isWebOriginWithHost(args.origin)
        ? refusal(method, ' with cookies for an origin that is not an http(s) site')
        : null
    case 'Storage.clearDataForStorageKey': {
      const storageKey = typeof args.storageKey === 'string' ? args.storageKey : undefined
      return includesCookies(args.storageTypes) && !isWebOriginWithHost(storageKey?.split('^')[0])
        ? refusal(method, ' with cookies for a storage key that is not an http(s) site')
        : null
    }
    default:
      return null
  }
}

export type AgentCdpCommandScreen =
  | { refusal: string }
  | { refusal: null; params: Record<string, unknown> | undefined }

/**
 * Refuses agent CDP commands that would wipe cookies across the whole browser profile. Scoped
 * deletes and reads pass through; the returned params are what must be forwarded.
 */
export function screenAgentCdpCommand(
  method: string,
  params: Record<string, unknown> | undefined
): AgentCdpCommandScreen {
  const args = params ?? {}
  if (method !== 'Target.sendMessageToTarget') {
    const reason = refuseWipe(method, args)
    return reason ? { refusal: reason } : { refusal: null, params }
  }
  // Non-flat sessions carry a whole command in a string; forward our own serialization of it so
  // Chromium runs exactly the command checked here (duplicate keys parse differently).
  let inner: unknown
  try {
    inner = typeof args.message === 'string' ? JSON.parse(args.message) : undefined
  } catch {
    inner = undefined
  }
  if (!isRecord(inner)) {
    return { refusal: 'Target.sendMessageToTarget needs message to be a JSON CDP command.' }
  }
  if (typeof inner.method === 'string') {
    const nested = screenAgentCdpCommand(
      inner.method,
      isRecord(inner.params) ? inner.params : undefined
    )
    if (nested.refusal !== null) {
      return nested
    }
    if (nested.params !== undefined) {
      inner = { ...inner, params: nested.params }
    }
  }
  return { refusal: null, params: { ...args, message: JSON.stringify(inner) } }
}
