// Prepares the running app for the checks, and gives back the screen its user had open.
import { waitUntilReady } from '../../../config/scripts/quibo-cdp-smoke-ready.mjs'

const HOME_NAV = '[data-testid="quibo-nav-home"]'

function readShellState() {
  const current = (prefix, value) =>
    document.querySelector(`[data-testid^="${prefix}"][aria-current="${value}"]`)?.dataset.testid ??
    null
  return {
    org: current('quibo-org-tile-', 'true'),
    // Null while the sidebar is collapsed.
    nav: current('quibo-nav-', 'page'),
    settings: Boolean(document.querySelector('[data-testid^="settings-page-"]'))
  }
}

const click = (page, selector) =>
  page.evaluate((target) => document.querySelector(target)?.click(), selector)

const SIDEBAR_TOGGLE = '[data-quibo-topbar] button'
const SETTINGS_BUTTON = '[data-quibo-org-rail] > div:last-child button'

/** Makes the sidebar usable. Resolves to a function that restores section, organisation and sidebar. */
export async function openSidebar(page, timeoutMs) {
  const before = await page.evaluate(readShellState)
  if (before.settings && before.org) {
    // Selecting an organisation is what leaves Settings.
    await click(page, `[data-testid="${before.org}"]`)
  }
  const hasSidebar = () => page.evaluate((nav) => Boolean(document.querySelector(nav)), HOME_NAV)
  const collapsed = Boolean(
    await waitUntilReady(async () => ((await hasSidebar()) ? null : 'sidebar hidden'), 1_000)
  )
  if (collapsed) {
    await click(page, SIDEBAR_TOGGLE)
    const pending = await waitUntilReady(
      async () => ((await hasSidebar()) ? null : 'sidebar did not open'),
      timeoutMs
    )
    if (pending) {
      throw new Error(pending)
    }
  }
  const { nav } = await page.evaluate(readShellState)
  return async () => {
    if (before.org) {
      await click(page, `[data-testid="${before.org}"]`)
    }
    await click(page, nav ? `[data-testid="${nav}"]` : HOME_NAV)
    if (collapsed) {
      await click(page, SIDEBAR_TOGGLE)
    }
    if (before.settings) {
      await click(page, SETTINGS_BUTTON)
    }
  }
}
