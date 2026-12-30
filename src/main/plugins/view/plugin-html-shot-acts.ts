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
function pressScript(query: PluginShotQuery, url: string, ticket: string): string {
  return `(async () => {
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
    const started = performance.now()
    const remaining = await window.__orcaAuthorizeShotPress(${JSON.stringify(ticket)})
    if (!(remaining > 0)) return 'the press expired or the window became visible'
    const current = find()
    if (current.length !== 1 || current[0] !== target) return 'the target changed'
    if (target.matches(':disabled') || target.closest('[aria-disabled="true"]')) return 'the control is disabled'
    if (target.form && target.type !== 'button') return 'cannot submit or reset a form'
    if (location.href !== ${JSON.stringify(url)}) return 'the panel navigated'
    if (performance.now() - started >= remaining) return 'the press expired'
    target.click()
    return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))
  })()`
}

// A reload can defer the script until after the user shows Orca. Authorize from main only
// when the isolated guest has found its target, with no wall-clock comparison across processes.
type PressTicket = { prepared: boolean; remaining: () => number }
const pendingPresses = new WeakMap<WebContents['ipc'], Map<string, PressTicket>>()

function pressTickets(guest: WebContents): Map<string, PressTicket> {
  const { ipc } = guest
  const existing = pendingPresses.get(ipc)
  if (existing) {
    return existing
  }
  const tickets = new Map<string, PressTicket>()
  ipc.handle('orca-plugin-shot-authorize', (event, ticket: string, phase: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) {
      return 0
    }
    const permit = tickets.get(ticket)
    if (!permit) {
      return 0
    }
    // A visibility event invalidates even a prepared ticket while its reply is in flight.
    if (phase === 'prepare' && !permit.prepared) {
      permit.prepared = true
      return permit.remaining()
    }
    tickets.delete(ticket)
    return phase === 'commit' && permit.prepared ? permit.remaining() : 0
  })
  pendingPresses.set(ipc, tickets)
  return tickets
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
    const tickets = pressTickets(guest)
    const ticket = randomUUID()
    const expires = performance.now() + PRESS_TIMEOUT_MS
    tickets.set(ticket, {
      prepared: false,
      remaining: () =>
        owner.isDestroyed() || guest.isDestroyed() || guest.getURL() !== guestUrl || windowShown()
          ? 0
          : expires - performance.now()
    })
    // An authorization reply can already be in flight when the user shows or restores Orca.
    const revoke = (): void => {
      tickets.delete(ticket)
      if (!guest.isDestroyed()) {
        guest.send('orca-plugin-shot-revoke', ticket)
      }
    }
    owner.on('show', revoke)
    owner.on('restore', revoke)
    owner.on('closed', revoke)
    let result: unknown
    try {
      result = await withTimeout<unknown>(
        guest.executeJavaScriptInIsolatedWorld(
          SHOT_WORLD,
          [{ code: pressScript(act.press, guestUrl, ticket) }],
          false
        ),
        PRESS_TIMEOUT_MS,
        'the panel did not finish drawing; the press may have run'
      )
    } finally {
      owner.off('show', revoke)
      owner.off('restore', revoke)
      owner.off('closed', revoke)
      tickets.delete(ticket)
    }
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
