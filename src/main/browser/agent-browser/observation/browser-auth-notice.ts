import type { WebContents } from 'electron'
import type {
  BrowserActionEffects,
  BrowserAuthNotice
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import type {
  BrowserSessionProfile,
  BrowserSessionProfileSource
} from '../../../../shared/browser/workspaces/browser-workspace-types'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { BrowserError } from '../../browser-error'
import {
  matchSignInPageUrl,
  NON_SIGN_IN_PREFIXES,
  pageShowsSignInField,
  SIGN_IN_PATH_SEGMENTS,
  SIGNED_IN_FLOW_SEGMENTS
} from '../../cookies/sign-in-import/browser-sign-in-page'
import { readRemoteCliAdmittedPage } from '../../routing/input-ownership/remote-cli-page-admission'

// Clear of Electron's 999, extension worlds and the 1207-1212/1998/1999 Orca already uses.
const SIGN_IN_PROMPT_WORLD_ID = 1_213
const AUTH_PROBE_TIMEOUT_MS = 1_500

const BROWSER_FAMILY_LABELS: Partial<Record<BrowserSessionProfileSource['browserFamily'], string>> =
  {
    chrome: 'Chrome',
    chromium: 'Chromium',
    brave: 'Brave',
    arc: 'Arc',
    edge: 'Edge',
    firefox: 'Firefox',
    safari: 'Safari',
    comet: 'Comet',
    helium: 'Helium',
    vivaldi: 'Vivaldi',
    'ego-lite': 'Ego Lite'
  }

export type BrowserAuthNoticeProfile = {
  profileId: string
  profileLabel: string
  importedFrom?: string
}

export function toBrowserAuthNoticeProfile(
  profile: Pick<BrowserSessionProfile, 'id' | 'label' | 'source'>
): BrowserAuthNoticeProfile {
  const importedFrom = profile.source
    ? BROWSER_FAMILY_LABELS[profile.source.browserFamily]
    : undefined
  return {
    profileId: profile.id,
    profileLabel: profile.label,
    ...(importedFrom ? { importedFrom } : {})
  }
}

// Runs in an isolated world only on HTTP 404 pages to detect visible sign-in prompts without
// matching newsletter email inputs or documentation links.
const SIGN_IN_PROMPT_PROBE = `(() => {
  const MAX_SCAN = 250
  const SIGN_IN_SEGMENTS = new Set(${JSON.stringify([...SIGN_IN_PATH_SEGMENTS])})
  const NON_SIGN_IN_PREFIXES = new Set(${JSON.stringify([...NON_SIGN_IN_PREFIXES])})
  const SIGNED_IN_FLOW_SEGMENTS = new Set(${JSON.stringify([...SIGNED_IN_FLOW_SEGMENTS])})
  const SIGN_IN_TEXT = /^(sign[\\s-]?in|log[\\s-]?in)(\\s+(with\\s+\\S+|to\\s+\\S+|here|now|again))?$/i

  const visible = (el) => {
    if (el.disabled || el.getAttribute('aria-hidden') === 'true') return false
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const rect = el.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && (s.opacity === '' || Number(s.opacity) > 0.05)
  }

  const parseHttpUrl = (raw) => {
    if (!raw) return null
    try {
      const url = new URL(raw, location.href)
      return url.protocol === 'http:' || url.protocol === 'https:' ? url : null
    } catch {
      return null
    }
  }

  const classifyHref = (url) => {
    const segs = url.pathname.toLowerCase().split('/').filter(Boolean).map((s) => s.replace(/\\.(php|html?|aspx?|jsp|do)$/, ''))
    if (segs.length === 0) return 'other'
    if (NON_SIGN_IN_PREFIXES.has(segs[0]) || segs.some((s) => SIGNED_IN_FLOW_SEGMENTS.has(s))) return 'excluded'
    const head = segs.slice(0, 2)
    if (head.some((s) => SIGN_IN_SEGMENTS.has(s))) return 'sign-in'
    const last = head[head.length - 1]
    return (head.length === 1 && last === 'session') || (last === 'new' && (head[head.length - 2] === 'session' || head[head.length - 2] === 'sessions')) ? 'sign-in' : 'other'
  }

  let scanned = 0
  for (const input of document.querySelectorAll('input')) {
    if (++scanned > MAX_SCAN) break
    if (input.readOnly) continue
    const type = (input.getAttribute('type') || 'text').toLowerCase()
    const ac = (input.getAttribute('autocomplete') || '').toLowerCase()
    if (ac.includes('new-password')) continue
    if ((type === 'password' || ac.includes('current-password') || ac.includes('username') || ac.includes('webauthn')) && visible(input)) return true
  }

  scanned = 0
  for (const form of document.querySelectorAll('form[action]')) {
    if (++scanned > MAX_SCAN) break
    const actionUrl = parseHttpUrl(form.getAttribute('action'))
    if (actionUrl && classifyHref(actionUrl) === 'sign-in' && visible(form)) return true
  }

  scanned = 0
  for (const el of document.querySelectorAll('a[href], button, input[type="submit"], input[type="button"], [role="button"], [role="link"]')) {
    if (++scanned > MAX_SCAN) break
    const hrefUrl = el.tagName === 'A' ? parseHttpUrl(el.getAttribute('href')) : null
    const hrefKind = hrefUrl ? classifyHref(hrefUrl) : 'other'
    if (hrefKind === 'sign-in') {
      if (visible(el)) return true
      continue
    }
    if (hrefKind === 'excluded') continue
    const primary = ((el.tagName === 'INPUT' ? el.value : el.textContent) || '').trim()
    const label = (primary || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim()
    if (label.length > 0 && label.length <= 40 && SIGN_IN_TEXT.test(label) && visible(el)) return true
  }

  return false
})()`

async function runIsolatedBooleanProbe(
  guest: WebContents,
  expectedUrl: string,
  probe: () => Promise<boolean>
): Promise<boolean> {
  if (guest.isDestroyed() || guest.isLoadingMainFrame() || guest.getURL() !== expectedUrl) {
    return false
  }
  let matched: boolean
  try {
    matched = await readRemoteCliAdmittedPage(guest.id, () =>
      withTimeout(
        probe().catch(() => false),
        AUTH_PROBE_TIMEOUT_MS,
        false
      )
    )
  } catch (error) {
    if (error instanceof BrowserError) {
      throw error
    }
    return false
  }
  return !guest.isDestroyed() && guest.getURL() === expectedUrl && matched
}

function buildNotice(
  kind: BrowserAuthNotice['kind'],
  profile: BrowserAuthNoticeProfile,
  httpStatus?: number
): BrowserAuthNotice {
  return {
    kind,
    ...(httpStatus !== undefined && httpStatus > 0 ? { httpStatus } : {}),
    profileId: profile.profileId,
    profileLabel: profile.profileLabel,
    ...(profile.importedFrom ? { importedFrom: profile.importedFrom } : {})
  }
}

/** Classifies a settled page into a factual auth notice without probing normal 200 pages. */
export async function detectBrowserAuthNotice(input: {
  guest: WebContents
  url: string
  httpStatus: number | null
  profile: BrowserAuthNoticeProfile
  skipDomProbe?: boolean
}): Promise<BrowserAuthNotice | undefined> {
  const { guest, url, httpStatus, profile, skipDomProbe = false } = input

  if (httpStatus === 401 || httpStatus === 403) {
    return buildNotice('http-auth-error', profile, httpStatus)
  }

  if (httpStatus === null || httpStatus < 400) {
    const signInMatch = matchSignInPageUrl(url)
    if (!signInMatch) {
      return undefined
    }
    if (!signInMatch.needsField) {
      return buildNotice('sign-in-page', profile, httpStatus ?? undefined)
    }
    if (skipDomProbe) {
      return undefined
    }
    const showsField = await runIsolatedBooleanProbe(guest, url, () => pageShowsSignInField(guest))
    return showsField ? buildNotice('sign-in-page', profile, httpStatus ?? undefined) : undefined
  }

  if (httpStatus === 404 && !skipDomProbe) {
    const showsPrompt = await runIsolatedBooleanProbe(guest, url, async () => {
      const result: unknown = await guest.executeJavaScriptInIsolatedWorld(
        SIGN_IN_PROMPT_WORLD_ID,
        [{ code: SIGN_IN_PROMPT_PROBE }]
      )
      return result === true
    })
    return showsPrompt ? buildNotice('not-found-sign-in-prompt', profile, 404) : undefined
  }

  return undefined
}

/** Populates `effects.httpStatus` (>= 400) and `effects.authNotice` after a settled navigation. */
export async function applyActionAuthEffects(input: {
  effects: BrowserActionEffects
  guest: WebContents
  url: string
  httpStatus: number | null
  crossDocumentNavigated: boolean
  urlChanged: boolean
  skipDomProbe: boolean
  profile: BrowserAuthNoticeProfile
  isCurrentGuest?: () => boolean
  isStillLoading?: () => boolean
}): Promise<void> {
  const { effects, guest, url, httpStatus, crossDocumentNavigated, urlChanged, skipDomProbe } =
    input
  if (!crossDocumentNavigated && (!urlChanged || (httpStatus !== null && httpStatus >= 400))) {
    return
  }
  if (crossDocumentNavigated && httpStatus !== null && httpStatus >= 400) {
    effects.httpStatus = httpStatus
  }
  // Watch the probed guest directly so mid-probe navigations are caught even after a guest swap.
  let navigatedDuringProbe = false
  const onStart = (
    details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>
  ): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      navigatedDuringProbe = true
    }
  }
  const canListen = typeof guest.on === 'function' && typeof guest.removeListener === 'function'
  if (canListen && !guest.isDestroyed()) {
    guest.on('did-start-navigation', onStart)
  }
  let authNotice: BrowserAuthNotice | undefined
  try {
    // Never discard a completed action's result if remote-CLI admission is revoked mid-probe.
    authNotice = await detectBrowserAuthNotice({
      guest,
      url,
      httpStatus,
      profile: input.profile,
      skipDomProbe
    }).catch(() => undefined)
  } finally {
    if (canListen && !guest.isDestroyed()) {
      guest.removeListener('did-start-navigation', onStart)
    }
  }
  if (navigatedDuringProbe || input.isCurrentGuest?.() === false) {
    effects.page = undefined
    effects.httpStatus = undefined
    effects.authNotice = undefined
    effects.settled = false
    if (input.isStillLoading?.()) {
      effects.loading = true
    }
    return
  }
  if (authNotice) {
    effects.authNotice = authNotice
  }
}

/** Runs snapshot enrichment and auth/status reads under one post-capture navigation/guest guard. */
export async function withSnapshotAuthGuard<T>(input: {
  guest: WebContents
  url: string
  isCurrentGuest: () => boolean
  getHttpStatus: () => number | null
  profile: BrowserAuthNoticeProfile
  skipDomProbe: boolean
  run: (isCurrentDoc: () => boolean) => Promise<T>
}): Promise<T & { httpStatus?: number; authNotice?: BrowserAuthNotice }> {
  const { guest, url } = input
  let navigated = false
  const onNavigate = (): void => {
    navigated = true
  }
  const canListen = typeof guest.on === 'function' && typeof guest.removeListener === 'function'
  if (canListen && !guest.isDestroyed()) {
    guest.on('did-navigate', onNavigate)
  }
  const isCurrentDoc = (): boolean =>
    !navigated && !guest.isDestroyed() && guest.getURL() === url && input.isCurrentGuest()
  try {
    const value = await input.run(isCurrentDoc)
    const httpStatus = isCurrentDoc() ? input.getHttpStatus() : null
    const authNotice = isCurrentDoc()
      ? await detectBrowserAuthNotice({
          guest,
          url,
          httpStatus,
          profile: input.profile,
          skipDomProbe: input.skipDomProbe
        })
      : undefined
    const stillCurrent = isCurrentDoc()
    return {
      ...value,
      ...(stillCurrent && httpStatus !== null ? { httpStatus } : {}),
      ...(stillCurrent && authNotice ? { authNotice } : {})
    }
  } finally {
    if (canListen && !guest.isDestroyed()) {
      guest.removeListener('did-navigate', onNavigate)
    }
  }
}
