// The CDP smoke's steps in the Settings window: Orca's pages, the organisation's, and closing it.
import { POLL_MS } from './quibo-cdp-smoke-ready.mjs'

export const SETTINGS_STEPS = [
  { name: 'Settings General', kind: 'settings', id: 'general', text: 'Workspace folder' },
  { name: 'Settings Accounts', kind: 'settings', id: 'accounts', text: 'AI Accounts' },
  {
    name: 'Settings Remote servers',
    kind: 'settings',
    id: 'remote-hosts',
    text: 'Remote Quibo servers'
  },
  { name: 'Organisation Overview', kind: 'org-page', id: 'overview', text: 'Engine online' },
  { name: 'Organisation Members', kind: 'org-page', id: 'members', text: 'Ada Sample' },
  { name: 'Organisation Workflows', kind: 'org-page', id: 'workflows', text: 'implement' },
  { name: 'Organisation Secrets', kind: 'org-page', id: 'secrets', text: 'acme-web' },
  { name: 'Organisation Integrations', kind: 'org-page', id: 'integrations', text: 'Notion for' },
  { name: 'Organisation Remote hosts', kind: 'org-page', id: 'remote-hosts', text: 'build box 1' },
  { name: 'Organisation Budgets', kind: 'org-page', id: 'budgets', text: 'Used this week' },
  // Last, because the window covers the shell until it closes.
  { name: 'Close Settings', kind: 'close-settings' }
]

const PERSONAL_MENU = '[data-testid="quibo-personal-menu"]'
const WINDOW = '[data-testid="quibo-settings-window"]'
const SIDEBAR = `${WINDOW} [data-settings-sidebar]`
const SHELL_BEHIND = `document.querySelector('[data-quibo-shell] main')`

const pause = `new Promise((resolve) => setTimeout(resolve, ${POLL_MS}))`

function appPage({ id, text }) {
  const row = `document.querySelector('${WINDOW} [data-testid="settings-page-${id}"]')`
  return {
    targetPending: `${row} || document.querySelector('${PERSONAL_MENU}')
      ? null
      : 'personal menu not found'`,
    click: `(async () => {
      // Radix menus open on pointerdown, not on click.
      if (!${row}) document.querySelector('${PERSONAL_MENU}')?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
      )
      const until = Date.now() + 10_000
      while (!${row}) {
        if (Date.now() > until) return false
        document.querySelector('[data-testid="quibo-personal-appearance"]')?.click()
        await ${pause}
      }
      ${row}.click()
      return true
    })()`,
    screenPending: `(() => {
      if (${row}?.getAttribute('aria-current') !== 'page') return 'did not become selected'
      const shown = document.querySelector('${WINDOW}').innerText
      if (!shown.includes(${JSON.stringify(text)})) return 'page not rendered'
      return ${SHELL_BEHIND}?.innerText.trim() ? null : 'the screen behind is gone'
    })()`
  }
}

function orgPage({ id, text }) {
  const row = `document.querySelector('${SIDEBAR} [data-testid="quibo-org-page-${id}"]')`
  return {
    targetPending: `${row} ? null : 'not in the settings sidebar'`,
    click: `(() => {
      ${row}.click()
      return true
    })()`,
    screenPending: `(() => {
      const current = [...document.querySelectorAll('${SIDEBAR} [aria-current="page"]')]
      if (current.length !== 1 || current[0] !== ${row}) return 'is not the only selected page'
      const back = document.querySelector('${SIDEBAR} > div:first-child')
      if (back.checkVisibility()) return 'Back to app is visible'
      const page = document.querySelector('${WINDOW} [data-testid="quibo-org-page"]')
      return page?.innerText.includes(${JSON.stringify(text)}) ? null : 'page not rendered'
    })()`
  }
}

const CLOSE = {
  targetPending: `document.querySelector('${WINDOW}') ? null : 'the window is not open'`,
  click: `(() => {
    document.querySelector('[data-testid="quibo-settings-close"]')?.click()
    return true
  })()`,
  screenPending: `(() => {
    if (document.querySelector('${WINDOW}')) return 'the window is still open'
    return ${SHELL_BEHIND}?.innerText.trim() ? null : 'the screen behind is empty'
  })()`
}

/** Null for a step outside Settings. Pending expressions evaluate to null once there is nothing to wait for. */
export function settingsStepExpressions(step) {
  switch (step.kind) {
    case 'settings':
      return appPage(step)
    case 'org-page':
      return orgPage(step)
    case 'close-settings':
      return CLOSE
    default:
      return null
  }
}
