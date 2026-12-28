import type {
  BrowserCookie,
  BrowserCookieGetResult
} from '#shared/browser/runtime/runtime-browser-contracts'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import { BrowserError } from '../browser-error'
import type { CdpCommandSender } from '../cdp/debugger/cdp-command-sender'
import { cdpCookiesFromCommand, type CdpCookie } from './browser-cdp-cookie'

/** Validates a cookie lookup URL before opening CDP or sending `Network.getCookies`. */
export function normalizeCookieGetUrl(url: string): string {
  const parsed = URL.parse(url)
  if (!parsed?.hostname || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new BrowserError(
      'invalid_argument',
      `Invalid cookie URL "${redactKagiSessionToken(url)}"`
    )
  }
  return parsed.href
}

function toBrowserCookie(cookie: CdpCookie): BrowserCookie {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain ?? '',
    path: cookie.path ?? '/',
    expires:
      typeof cookie.expires === 'number' && Number.isFinite(cookie.expires) ? cookie.expires : -1,
    httpOnly: cookie.httpOnly === true,
    secure: cookie.secure === true,
    sameSite: cookie.sameSite ?? ''
  }
}

/**
 * Reads cookies matching `url` via CDP `Network.getCookies({ urls })`.
 * agent-browser's `cookies get` takes no URL filter and reads only the active tab's cookies.
 */
export async function getCookiesForUrl(
  sender: CdpCommandSender,
  url: string
): Promise<BrowserCookieGetResult> {
  const normalizedUrl = normalizeCookieGetUrl(url)
  const cookies = cdpCookiesFromCommand(
    await sender('Network.getCookies', { urls: [normalizedUrl] })
  ).map(toBrowserCookie)
  return { cookies }
}
