import type { WebContents } from 'electron'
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
function pressScript(query: PluginShotQuery, url: string, deadline: number): string {
  return `(() => {
    if (location.href !== ${JSON.stringify(url)}) return 'the panel navigated'
    const q = ${JSON.stringify(query)}
    const matches = Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]')).filter(el =>
      el instanceof HTMLElement && !el.closest('a, [hidden], [inert], [aria-hidden="true"]') &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      el.offsetWidth > 0 && el.offsetHeight > 0 &&
      (!q.type || q.type.toLowerCase() === el.localName) &&
      (!q.role || q.role === (el.getAttribute('role') || 'button')) &&
      (!q.text || q.text === el.innerText.trim()) &&
      (!q.label || q.label === el.getAttribute('aria-label')) &&
      (!q.testId || q.testId === el.getAttribute('data-testid'))
    )
    if (matches.length !== 1) return 'expected one visible button or tab, found ' + matches.length
    const target = matches[0]
    if (target.matches(':disabled') || target.closest('[aria-disabled="true"]')) return 'the control is disabled'
    if (target.form && target.type !== 'button') return 'cannot submit or reset a form'
    // A guest reloading the same URL can defer execution beyond the host timeout.
    if (Date.now() >= ${deadline}) return 'the press expired'
    target.click()
    return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))
  })()`
}

/** HTML has no atom snapshot. A press goes to the live panel, without a trusted user gesture. */
export async function runPluginHtmlShotActs(
  guest: WebContents | undefined,
  guestUrl: string | null,
  acts: readonly PluginShotAct[],
  windowShown: () => boolean
): Promise<PluginShotActResult[]> {
  const results: PluginShotActResult[] = []
  for (const act of acts) {
    if (results.at(-1)?.ok === false) {
      results.push({ ok: false, error: 'not run: an earlier action failed' })
      continue
    }
    if (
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
    const result = await withTimeout<unknown>(
      guest.executeJavaScriptInIsolatedWorld(
        SHOT_WORLD,
        [{ code: pressScript(act.press, guestUrl, Date.now() + PRESS_TIMEOUT_MS) }],
        false
      ),
      PRESS_TIMEOUT_MS,
      'the panel did not finish drawing; the press may have run'
    )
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
