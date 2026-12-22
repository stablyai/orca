// What every check uses: its results, and the way to open a section.
import {
  buildClickExpression,
  buildScreenPendingExpression
} from '../../../config/scripts/quibo-cdp-smoke.mjs'
import { waitUntilReady } from '../../../config/scripts/quibo-cdp-smoke-ready.mjs'

export const pass = (detail) => ({ status: 'pass', detail })
export const fail = (detail) => ({ status: 'fail', detail })
export const skip = (detail) => ({ status: 'skip', detail })

/** Resolves to null once the section is on screen with its data, otherwise to what is pending. */
export async function openSection(page, id, view, timeoutMs) {
  const step = { kind: 'nav', id, view }
  if (!(await page.evaluate(buildClickExpression(step)))) {
    return `${id} button not found`
  }
  return waitUntilReady(() => page.evaluate(buildScreenPendingExpression(step)), timeoutMs)
}
