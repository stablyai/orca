// Waits out the start of the app, so that the checks never meet a shell that is still loading.
import { BELL } from '../../../config/scripts/quibo-cdp-smoke-machine-steps.mjs'
import { waitUntilReady } from '../../../config/scripts/quibo-cdp-smoke-ready.mjs'
import { watchAnnouncements } from './announcements.mjs'

// A start may load the page twice, so one look at a finished shell proves nothing.
const STABLE_MS = 5_000

/** Runs in the page. */
function readShell(bell) {
  const pending = () => {
    const shell = document.querySelector('[data-quibo-shell]')
    if (!shell) {
      return 'no Quibo shell'
    }
    if (!shell.querySelector('[data-quibo-topbar] button')) {
      return 'no top bar'
    }
    if (!shell.querySelector(bell)) {
      return 'no needs-you button'
    }
    if (shell.querySelector('[data-quibo-org-rail][aria-busy="true"]')) {
      return 'organisations still loading'
    }
    const main = shell.querySelector('main')
    if (!main) {
      return 'no content'
    }
    return main.getAttribute('aria-busy') === 'true' ? 'organisation still loading' : null
  }
  return { pending: pending(), document: performance.timeOrigin }
}

/** Resolves to the Orca announcements seen meanwhile; throws when the shell never settles. */
export async function waitForStableShell(page, timeoutMs) {
  const announced = new Set()
  let since = null
  const pending = await waitUntilReady(async () => {
    try {
      // Again after each reload: only the ones of a start are forgiven.
      for (const name of await watchAnnouncements(page)) {
        announced.add(name)
      }
      const shell = await page.evaluate(readShell, BELL)
      if (shell.pending || since?.document !== shell.document) {
        since = shell.pending ? null : { document: shell.document, at: Date.now() }
      }
      if (since && Date.now() - since.at >= STABLE_MS) {
        return null
      }
      return shell.pending ?? 'rendered, but it did not stay so for long enough'
    } catch (error) {
      since = null
      throw error
    }
  }, timeoutMs + STABLE_MS)
  if (pending) {
    throw new Error(`the Quibo shell did not finish loading: ${pending}`)
  }
  return announced
}
