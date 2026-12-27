import type {
  BrowserCookie,
  BrowserCookieGetResult
} from '#shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../browser-error'
import type { CdpCommandSender } from '../cdp/debugger/cdp-command-sender'
import { cdpCookiesFromCommand, type CdpCookie } from './browser-cdp-cookie'

function cookieGetHost(url: string | undefined): string {
  const parsed = URL.parse(url ?? '')
  if (!parsed?.hostname || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
    throw new BrowserError('invalid_argument', `Invalid cookie URL "${url ?? ''}"`)
  }
  return parsed.hostname
}

function browserCookieFromCdp(cdp: CdpCookie): BrowserCookie {
  return {
    name: cdp.name,
    value: cdp.value,
    domain: cdp.domain ?? '',
    path: cdp.path ?? '',
    expires: cdp.session ? 0 : (cdp.expires ?? 0),
    httpOnly: cdp.httpOnly ?? false,
    secure: cdp.secure ?? false,
    sameSite: cdp.sameSite ?? 'unspecified'
  }
}

export async function getCookiesForUrl(
  sender: CdpCommandSender,
  url: string | undefined
): Promise<BrowserCookieGetResult> {
  if (!url) {
    return { cookies: [] }
  }
  // Rejects URLs with no cookie host before any CDP round trip.
  cookieGetHost(url)
  // Network.getCookies already scopes the reply to the URLs it is given, including parent-domain
  // cookies; no extra host filter, or `Domain=`-scoped cookies would be dropped.
  const cookies = cdpCookiesFromCommand(await sender('Network.getCookies', { urls: [url] }))
  return { cookies: cookies.map(browserCookieFromCdp) }
}
