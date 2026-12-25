import { isIP } from 'node:net'
import type { WebContents } from 'electron'
import { cookieImportSite } from '../../../../shared/browser/cookies/cookie-import-sites'

export const SIGN_IN_PATH_SEGMENTS = new Set([
  'login',
  'log-in',
  'log_in',
  'logon',
  'signin',
  'sign-in',
  'sign_in',
  'signon',
  'servicelogin',
  'authenticate'
])
const SIGN_IN_HOST_LABELS = new Set([
  'login',
  'signin',
  'auth',
  'sso',
  'accounts',
  'id',
  'identity'
])
// A signed-in person passes through these (OAuth consent, device codes); an import there could swap accounts.
export const SIGNED_IN_FLOW_SEGMENTS = new Set([
  'oauth',
  'oauth2',
  'authorize',
  'consent',
  'device',
  'callback',
  'logout',
  'signout',
  'sign-out'
])
// Article and documentation paths like /docs/guides/login are not sign-in pages.
export const NON_SIGN_IN_PREFIXES = new Set([
  'docs',
  'doc',
  'guide',
  'guides',
  'help',
  'blog',
  'wiki',
  'articles',
  'reference'
])
const MAX_PATH_SEGMENTS = 2

function stripExtension(segment: string): string {
  return segment.replace(/\.(php|html?|aspx?|jsp|do)$/, '')
}

function pathSegments(url: URL): string[] {
  return url.pathname.toLowerCase().split('/').filter(Boolean).map(stripExtension)
}

function hasSignInPath(segments: readonly string[]): boolean {
  if (segments.length > 0 && NON_SIGN_IN_PREFIXES.has(segments[0] ?? '')) {
    return false
  }
  const head = segments.slice(0, MAX_PATH_SEGMENTS)
  if (head.some((segment) => SIGN_IN_PATH_SEGMENTS.has(segment))) {
    return true
  }
  // Rails-style sign-in forms: /session, /sessions/new.
  const last = head.at(-1)
  return (
    (head.length === 1 && last === 'session') ||
    (last === 'new' && (head.at(-2) === 'session' || head.at(-2) === 'sessions'))
  )
}

export type SignInUrlMatch = {
  /** Only the host says sign-in (accounts.example.com): the page must also show a sign-in field. */
  needsField: boolean
}

export type SignInPageMatch = SignInUrlMatch & {
  /** Registrable domain, e.g. "github.com". */
  site: string
}

/** Whether an http(s) URL looks like a sign-in page (including localhost and internal hosts). */
export function matchSignInPageUrl(rawUrl: string): SignInUrlMatch | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return null
  }
  const host = url.hostname.toLowerCase()
  const segments = pathSegments(url)
  if (segments.some((segment) => SIGNED_IN_FLOW_SEGMENTS.has(segment))) {
    return null
  }
  // Why the path alone is enough: button-first sign-in pages show no field until a click.
  const byPath = hasSignInPath(segments)
  const byHost =
    !isIP(host.replace(/^\[|\]$/g, '')) &&
    host.includes('.') &&
    SIGN_IN_HOST_LABELS.has(host.split('.')[0] ?? '')
  if (!byPath && !byHost) {
    return null
  }
  return { needsField: !byPath }
}

/** Whether this URL looks like a sign-in page, and for which site. */
export function signInPageMatch(rawUrl: string): SignInPageMatch | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  // Never offer to import a login onto a plaintext page.
  if (url.protocol !== 'https:') {
    return null
  }
  const host = url.hostname.toLowerCase()
  // Local dev servers and bare addresses have nothing in another browser worth bringing over.
  if (!host.includes('.') || host.endsWith('.localhost') || isIP(host.replace(/^\[|\]$/g, ''))) {
    return null
  }
  const match = matchSignInPageUrl(rawUrl)
  if (!match) {
    return null
  }
  const site = cookieImportSite(host)
  return site && site.includes('.') ? { site, needsField: match.needsField } : null
}

const SIGN_IN_FIELD_WORLD_ID = 1_211

// Runs in an isolated world: the page's own script can't see or fake the answer.
const SIGN_IN_FIELD_PROBE = `(() => {
  const visible = (el) => {
    if (el.disabled || el.readOnly) return false
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const rect = el.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return false
    const style = getComputedStyle(el)
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05
  }
  const accountName = /user|email|login|account|identifier/i
  for (const input of document.querySelectorAll('input')) {
    const type = (input.getAttribute('type') || 'text').toLowerCase()
    const autocomplete = (input.getAttribute('autocomplete') || '').toLowerCase()
    if (autocomplete.includes('new-password')) continue
    const credential =
      type === 'password' ||
      type === 'email' ||
      autocomplete.includes('username') ||
      autocomplete.includes('webauthn') ||
      autocomplete.includes('current-password') ||
      (type === 'text' && accountName.test((input.name || '') + ' ' + (input.id || '')))
    if (credential && visible(input)) return true
  }
  return false
})()`

/** Whether the page shows a field to sign in with: a password, or the account-name step before one. */
export async function pageShowsSignInField(guest: WebContents): Promise<boolean> {
  if (guest.isDestroyed() || guest.isLoadingMainFrame()) {
    return false
  }
  try {
    const result: unknown = await guest.executeJavaScriptInIsolatedWorld(SIGN_IN_FIELD_WORLD_ID, [
      { code: SIGN_IN_FIELD_PROBE }
    ])
    return result === true
  } catch {
    return false
  }
}
