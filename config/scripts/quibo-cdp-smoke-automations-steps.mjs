// The CDP smoke's Escape step on the Automations list, which must stay on screen.
import { sleep } from './quibo-cdp-smoke-ready.mjs'

const AFTER_ESCAPE_MS = 500

const LIST_PENDING = `(() => {
  if (document.querySelector('[data-testid="quibo-nav-automations"]')?.getAttribute('aria-current') !== 'page') {
    const now = document.querySelector('[data-testid^="quibo-nav-"][aria-current="page"]')
    return 'Automations is not selected, but ' + (now?.dataset.testid ?? 'nothing')
  }
  const list = document.querySelector('[data-quibo-shell] main [data-rail-page]')
  if (!list?.checkVisibility()) return 'the list is not on screen'
  // Only a detail or a run has this title.
  return list.querySelector('[data-automations-page-title]') ? 'an automation is open' : null
})()`

const WATCH_ESCAPE = `(() => {
  window.__smokeEscapeTaken = null
  window.addEventListener('keydown', (event) => { window.__smokeEscapeTaken = event.defaultPrevented }, { once: true })
})()`

// The smoke profile has no workspace to jump to, so there the fault only shows in Orca's view.
const LEFT_THE_LIST = `(() => {
  if (window.__smokeEscapeTaken !== true) return 'the page did not take Escape'
  if (window.__store?.getState().activeView === 'terminal') return 'Escape switched Orca to its terminal view'
  return ${LIST_PENDING}
})()`

async function escapeOnTheList({ evaluate, pressEscape, waitUntilReady, timeoutMs }) {
  const notReady = await waitUntilReady(() => evaluate(LIST_PENDING), timeoutMs)
  if (notReady) {
    return `before Escape, ${notReady}`
  }
  await evaluate(WATCH_ESCAPE)
  await pressEscape()
  // A jump follows the key, so an immediate look would miss it.
  await sleep(AFTER_ESCAPE_MS)
  return evaluate(LEFT_THE_LIST)
}

export const AUTOMATIONS_STEPS = [{ name: 'Escape on Automations', run: escapeOnTheList }]
