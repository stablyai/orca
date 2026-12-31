import { session } from 'electron'
import { GEMINI_APP_USAGE_PAGE, type GeminiAppUsage } from '#shared/agent-usage/gemini-app-usage'
import { openHiddenHelperWindow } from '../../../browser/hidden-helper-window'
import { getLoadedBrowserHub } from '../../../browser/hub/browser-hub-loader'
import { parseGeminiAppUsage, type UsageCard } from './gemini-app-page'

const readCard = String.raw`(() => {
  if (location.href !== 'https://gemini.google.com/usage') return null
  const visible = el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    && el.getClientRects().length > 0 && !el.closest('[aria-hidden="true"]')
  const text = el => el.innerText?.trim().replace(/\s+/g, ' ') || ''
  const one = items => items.length === 1 ? items[0] : null
  const label = el => el.getAttribute('aria-label')?.trim()
  const headings = [...document.querySelectorAll('h1,h2,h3,h4,[role="heading"]')].filter(visible)
  const title = one(headings.filter(el => /^Usage limits$/i.test(text(el))))
  const group = one([...document.querySelectorAll('[aria-label]')].filter(el =>
    visible(el) && /^Usage windows$/i.test(label(el))))
  if (!title || !group) {
    return [...document.querySelectorAll('a[href^="https://accounts.google.com/"]')]
      .some(el => visible(el) && /^Sign in$/i.test(text(el))) ? 'signIn' : null
  }
  let card = group
  while (card && !card.contains(title)) card = card.parentElement
  if (!card || card === document.body || card === document.documentElement) return null
  const lines = el => el.innerText.split(/\n/).map(s => s.trim()).filter(Boolean)
  const readWindow = name => {
    const nodes = [...group.querySelectorAll('*')].filter(el => visible(el) &&
      (name.test(label(el)) || name.test(text(el))))
    let el = one(nodes.filter(n => !nodes.some(m => n !== m && n.contains(m))))
    while (el && el !== group) {
      const values = lines(el)
      if (values.some(s => /^(Current usage|Weekly limit)$/i.test(s) && !name.test(s))) return []
      if (values.some(s => s.includes('%'))) {
        return values.filter(s => s.includes('%') || /^Resets\b/i.test(s))
          .map(s => s.length < 64 && /^[\w\s:%.,+-]+$/.test(s) ? s : 'invalid%')
      }
      el = el.parentElement
    }
    return []
  }
  return {
    language: document.documentElement.lang,
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    plans: lines(card).filter(s => /^(ULTRA|PRO|PLUS)$/i.test(s)),
    updates: lines(card).filter(s => /^Updated (just now|\d{1,4} (minute|hour)s? ago)$/i.test(s)),
    current: readWindow(/^Current usage$/i),
    weekly: readWindow(/^Weekly limit$/i)
  }
})()`

export function defaultUsageSession(): Electron.Session | null {
  const hub = getLoadedBrowserHub()
  if (!hub) {
    return null
  }
  const { browserSessionRegistry } = hub
  const profile = browserSessionRegistry.getDefaultProfile()
  if (
    !profile ||
    browserSessionRegistry.isPartitionDeferred(profile.partition) ||
    browserSessionRegistry.needsSessionInitialization(profile.partition) ||
    browserSessionRegistry.whenSessionInitializing(profile.partition)
  ) {
    return null
  }
  return session.fromPartition(profile.partition)
}

export async function fetchGeminiAppUsage(
  profile: Electron.Session,
  signal: AbortSignal
): Promise<GeminiAppUsage> {
  if (signal.aborted || profile !== defaultUsageSession()) {
    return { status: 'notReady' }
  }
  const win = openHiddenHelperWindow(profile, true)
  const page = win.webContents
  let timeout: NodeJS.Timeout | undefined
  let retry: NodeJS.Timeout | undefined
  const { promise, resolve } = Promise.withResolvers<GeminiAppUsage>()
  const abort = () => resolve({ status: 'unavailable' })
  const guard = (event: Electron.Event, url: string) => {
    if (url !== GEMINI_APP_USAGE_PAGE) {
      event.preventDefault()
      resolve({
        status: URL.parse(url)?.hostname === 'accounts.google.com' ? 'signIn' : 'unsupported'
      })
    }
  }
  let attempted = false
  async function extract(): Promise<void> {
    if (page.isDestroyed() || page.getURL() !== GEMINI_APP_USAGE_PAGE) {
      abort()
      return
    }
    const card: UsageCard | 'signIn' | null = await page.executeJavaScriptInIsolatedWorld(1001, [
      { code: readCard }
    ])
    if (page.isDestroyed() || signal.aborted || page.getURL() !== GEMINI_APP_USAGE_PAGE) {
      abort()
      return
    }
    if (card === 'signIn') {
      resolve({ status: 'signIn' })
      return
    }
    attempted = true
    if (card && card.current.length && card.weekly.length) {
      resolve(parseGeminiAppUsage(card, Date.now()))
      return
    }
    retry = setTimeout(() => void extract().catch(abort), 500)
  }
  try {
    signal.addEventListener('abort', abort, { once: true })
    page.setWindowOpenHandler(() => ({ action: 'deny' }))
    page.setAudioMuted(true)
    page.on('will-navigate', (event) => guard(event, event.url))
    page.on('will-redirect', (event) => {
      if (event.isMainFrame) {
        guard(event, event.url)
      }
    })
    page.once('destroyed', abort)
    page.once('render-process-gone', abort)
    timeout = setTimeout(() => resolve({ status: attempted ? 'unsupported' : 'timeout' }), 15000)
    void win.loadURL(GEMINI_APP_USAGE_PAGE).then(extract).catch(abort)
    return await promise
  } finally {
    clearTimeout(timeout)
    clearTimeout(retry)
    signal.removeEventListener('abort', abort)
    if (!win.isDestroyed()) {
      win.destroy()
    }
  }
}
