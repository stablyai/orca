import { randomUUID } from 'node:crypto'
import type { BrowserWindow, WebContents } from 'electron'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type {
  PluginShotAct,
  PluginShotActResult,
  PluginShotQuery
} from '#shared/plugins/view/plugin-shot-acts'

// A world of our own in the HTML guest, separate from both the page and Electron's preload.
const SHOT_WORLD = 1001
const PRESS_TIMEOUT_MS = 2000

/** Only the query is supplied by the caller. Never evaluate a selector or script from the CLI. */
function preparePressScript(query: PluginShotQuery, url: string, ticket: string): string {
  return `(() => {
    if (location.href !== ${JSON.stringify(url)}) return 'the panel navigated'
    const q = ${JSON.stringify(query)}
    const find = () => Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).filter(el =>
      el instanceof HTMLElement && !el.closest('a, [hidden], [inert], [aria-hidden="true"]') &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      el.offsetWidth > 0 && el.offsetHeight > 0 &&
      (!q.type || q.type.toLowerCase() === el.localName) &&
      (!q.role || q.role === (el.getAttribute('role') || 'button')) &&
      (!q.text || q.text === el.innerText.trim()) &&
      (!q.label || q.label === el.getAttribute('aria-label')) &&
      (!q.testId || q.testId === el.getAttribute('data-testid'))
    )
    const matches = find()
    if (matches.length !== 1) return 'expected one visible button or tab, found ' + matches.length
    const target = matches[0]
    const key = ${JSON.stringify(ticket)}
    const expires = performance.now() + ${PRESS_TIMEOUT_MS}
    const events = new AbortController()
    const discard = () => {
      clearTimeout(timer)
      events.abort()
      delete globalThis[key]
    }
    const timer = setTimeout(discard, ${PRESS_TIMEOUT_MS})
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) discard()
    }, { signal: events.signal })
    window.addEventListener('pagehide', discard, { signal: events.signal })
    const press = async () => {
      await new Promise(resolve => requestAnimationFrame(resolve))
      if (globalThis[key]?.press !== press) return 'the press was cancelled'
      discard()
      const current = find()
      if (current.length !== 1 || current[0] !== target) return 'the target changed'
      if (target.matches(':disabled') || target.closest('[aria-disabled="true"]')) return 'the control is disabled'
      if (target.form && target.type !== 'button') return 'cannot submit or reset a form'
      if (location.href !== ${JSON.stringify(url)}) return 'the panel navigated'
      if (performance.now() >= expires) return 'the press expired'
      target.click()
      return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))
    }
    globalThis[key] = { press, discard }
    return true
  })()`
}

async function pressWhileHidden(
  guest: WebContents,
  url: string,
  query: PluginShotQuery,
  owner: BrowserWindow,
  windowShown: () => boolean
): Promise<unknown> {
  const ticket = randomUUID()
  const expires = performance.now() + PRESS_TIMEOUT_MS
  const run = (code: string) =>
    guest.executeJavaScriptInIsolatedWorld(SHOT_WORLD, [{ code }], false)
  const slot = `globalThis[${JSON.stringify(ticket)}]`
  let cancelled = false
  const cancel = (): void => {
    if (cancelled) {
      return
    }
    cancelled = true
    // The click may already be queued in Chromium. Invalidate its document-local capability too.
    if (!guest.isDestroyed()) {
      void run(`${slot}?.discard()`).catch((error) => {
        if (!guest.isDestroyed() && guest.getURL() === url) {
          console.warn('Failed to cancel a queued panel press', error)
        }
      })
    }
  }
  owner.on('show', cancel)
  owner.on('restore', cancel)
  owner.on('closed', cancel)
  try {
    const ready = await withTimeout<unknown>(
      run(preparePressScript(query, url, ticket)),
      PRESS_TIMEOUT_MS,
      'the panel did not prepare the press'
    )
    if (ready !== true) {
      return ready
    }
    const remaining = expires - performance.now()
    if (
      cancelled ||
      remaining <= 0 ||
      owner.isDestroyed() ||
      guest.isDestroyed() ||
      guest.getURL() !== url ||
      windowShown()
    ) {
      return 'the press expired or the window became visible'
    }
    return await withTimeout<unknown>(
      run(`${slot}?.press() ?? 'the press expired, was cancelled or the panel navigated'`),
      remaining,
      'the panel did not finish drawing; the press may have run'
    )
  } finally {
    if (performance.now() >= expires) {
      cancel()
    }
    owner.off('show', cancel)
    owner.off('restore', cancel)
    owner.off('closed', cancel)
  }
}

/** HTML has no atom snapshot. A press goes to the live panel, without a trusted user gesture. */
export async function runPluginHtmlShotActs(
  guest: WebContents | undefined,
  guestUrl: string | null,
  acts: readonly PluginShotAct[],
  windowShown: () => boolean,
  owner: BrowserWindow | null
): Promise<PluginShotActResult[]> {
  const results: PluginShotActResult[] = []
  for (const act of acts) {
    if (results.at(-1)?.ok === false) {
      results.push({ ok: false, error: 'not run: an earlier action failed' })
      continue
    }
    if (
      !owner ||
      owner.isDestroyed() ||
      !guest ||
      !guestUrl ||
      guest.isDestroyed() ||
      guest.getURL() !== guestUrl ||
      windowShown() ||
      !('press' in act)
    ) {
      results.push({
        ok: false,
        error: 'press: expected a loaded HTML panel in a hidden or minimized window'
      })
      continue
    }
    const result = await pressWhileHidden(guest, guestUrl, act.press, owner, windowShown)
    if (result === true) {
      results.push({ ok: true })
    } else {
      results.push({
        ok: false,
        error: typeof result === 'string' ? `press: ${result}` : 'press failed'
      })
    }
  }
  return results
}
