// What every check uses: its results, and the way to open a section.
import { buildScreenPendingExpression } from '../../../config/scripts/quibo-cdp-smoke.mjs'
import { waitUntilReady } from '../../../config/scripts/quibo-cdp-smoke-ready.mjs'

export const pass = (detail) => ({ status: 'pass', detail })
export const fail = (detail) => ({ status: 'fail', detail })
export const skip = (detail) => ({ status: 'skip', detail })

/** Resolves to null once the section is on screen with its data, otherwise to what is pending. */
export async function openSection(page, id, view, timeoutMs) {
  const clicked = await page.evaluate((testId) => {
    const nav = document.querySelector(`[data-testid="${testId}"]`)
    nav?.click()
    return Boolean(nav)
  }, `quibo-nav-${id}`)
  if (!clicked) {
    return `${id} nav item not found`
  }
  const step = { kind: 'nav', id, view }
  return waitUntilReady(() => page.evaluate(buildScreenPendingExpression(step)), timeoutMs)
}
