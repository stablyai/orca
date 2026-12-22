// Prepares the running app for the checks, and gives back the screen its user had open.
import {
  BELL,
  buildOpenNeedsYouExpression
} from '../../../config/scripts/quibo-cdp-smoke-machine-steps.mjs'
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
    settings: Boolean(document.querySelector('[data-testid="quibo-settings-window"]'))
  }
}

const click = (page, selector) =>
  page.evaluate((target) => document.querySelector(target)?.click(), selector)

const SIDEBAR_TOGGLE = '[data-quibo-topbar] button'
const PERSONAL_MENU = '[data-testid="quibo-personal-menu"]'

/** Makes the sidebar usable. Resolves to a function that restores section, organisation and sidebar. */
export async function openSidebar(page, timeoutMs) {
  const before = await page.evaluate(readShellState)
  if (before.settings) {
    await click(page, '[data-testid="quibo-settings-close"]')
    // Settings with unsaved changes asks its user first, and the smoke must not answer for them.
    const open = await waitUntilReady(
      async () =>
        (await page.evaluate(readShellState)).settings ? 'Settings did not close' : null,
      timeoutMs
    )
    if (open) {
      throw new Error(open)
    }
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
  const inNeedsYou = await page.evaluate(
    (bell) => document.querySelector(bell)?.getAttribute('aria-current') === 'page',
    BELL
  )
  return async () => {
    if (before.org) {
      await click(page, `[data-testid="${before.org}"]`)
    }
    if (nav === 'quibo-nav-automations') {
      // More may have closed when the smoke left Automations.
      await click(page, '[data-testid="quibo-nav-more"][data-state="closed"]')
    }
    await (inNeedsYou
      ? page.evaluate(buildOpenNeedsYouExpression())
      : click(page, nav ? `[data-testid="${nav}"]` : HOME_NAV))
    if (collapsed) {
      await click(page, SIDEBAR_TOGGLE)
    }
    if (before.settings) {
      await page.evaluate(async (menu) => {
        // Radix menus open on pointerdown, not on click.
        document
          .querySelector(menu)
          ?.dispatchEvent(
            new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
          )
        await new Promise((resolve) => setTimeout(resolve, 200))
        document.querySelector('[data-testid="quibo-personal-appearance"]')?.click()
      }, PERSONAL_MENU)
    }
  }
}
