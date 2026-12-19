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
// about:, custom schemes) and deletes every cookie, so only http(s) origins with a host pass.
function webOrigin(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  try {
    const url = new URL(value)
    const isWeb = (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== ''
    return isWeb ? url.origin : null
  } catch {
    return null
  }
}

function refusal(method: string, why: string): string {
  return `Quibo does not let agents run ${method}${why}: it would sign the user out of every site in this browser profile. ${SCOPED_ALTERNATIVES}`
}

// Cookie clears forward the origin as parsed here, so Chromium scopes by the host checked here.
function screenWipe(
  method: string,
  params: Record<string, unknown> | undefined
): AgentCdpCommandScreen {
  const args = params ?? {}
  switch (method) {
    case 'Network.clearBrowserCookies':
    case 'Storage.clearCookies':
      return { refusal: refusal(method, '') }
    case 'Storage.clearDataForOrigin': {
      if (!includesCookies(args.storageTypes)) {
        return { refusal: null, params }
      }
      const origin = webOrigin(args.origin)
      return origin
        ? { refusal: null, params: { ...args, origin } }
        : { refusal: refusal(method, ' with cookies for an origin that is not an http(s) site') }
    }
    case 'Storage.clearDataForStorageKey': {
      if (!includesCookies(args.storageTypes)) {
        return { refusal: null, params }
      }
      const [first, ...rest] = typeof args.storageKey === 'string' ? args.storageKey.split('^') : []
      const origin = webOrigin(first)
      return origin
        ? { refusal: null, params: { ...args, storageKey: [`${origin}/`, ...rest].join('^') } }
        : {
            refusal: refusal(method, ' with cookies for a storage key that is not an http(s) site')
          }
    }
    default:
      return { refusal: null, params }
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
  if (method !== 'Target.sendMessageToTarget') {
    return screenWipe(method, params)
  }
  const args = params ?? {}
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
  try {
    return { refusal: null, params: { ...args, message: JSON.stringify(inner) } }
  } catch {
    // Nesting JSON.parse accepts can still overflow the stack here; never throw on main.
    return { refusal: 'Target.sendMessageToTarget message is nested too deeply.' }
  }
}
