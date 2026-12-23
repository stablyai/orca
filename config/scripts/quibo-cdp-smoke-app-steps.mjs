// The CDP smoke's steps inside one app. The fake engine's apps have no repository on this computer.
import { POLL_MS } from './quibo-cdp-smoke-ready.mjs'

export const APP_STEPS = [
  { name: 'App detail', kind: 'app-detail', id: 'p1', text: 'Add its repository' },
  { name: 'Back to Apps', kind: 'app-back', id: 'p1' },
  { name: 'App from the sidebar', kind: 'sidebar-app', app: 'acme-api', text: 'Add its repository' }
]

const VIEW = '[data-testid="quibo-apps-view"]'

/** Null for a step outside an app. Pending expressions evaluate to null once there is nothing to wait for. */
export function appStepExpressions({ kind, id, app, text }) {
  const row = `document.querySelector('${VIEW} [data-quibo-app="${id}"]')`
  if (kind === 'app-detail') {
    return {
      targetPending: `document.querySelector('[data-testid="quibo-nav-apps"]') ? null : 'Apps button not found'`,
      click: `(async () => {
        document.querySelector('[data-testid="quibo-nav-apps"]').click()
        const until = Date.now() + 10_000
        while (!${row}) {
          if (Date.now() > until) return false
          await new Promise((resolve) => setTimeout(resolve, ${POLL_MS}))
        }
        ${row}.click()
        return true
      })()`,
      screenPending: `document.querySelector('${VIEW}')?.innerText.includes(${JSON.stringify(text)})
        ? null
        : 'app detail not rendered'`
    }
  }
  if (kind === 'app-back') {
    const back = `document.querySelector('${VIEW} [data-quibo-app-back]')`
    return {
      targetPending: `${back} ? null : 'back button not found'`,
      click: `(() => { ${back}.click(); return true })()`,
      screenPending: `${row} ? null : 'the list of apps did not come back'`
    }
  }
  if (kind === 'sidebar-app') {
    const link = `[...document.querySelectorAll('[data-testid="quibo-sidebar-app"]')].find((row) => row.innerText.trim() === ${JSON.stringify(app)})`
    return {
      targetPending: `${link} ? null : 'app not in the sidebar'`,
      click: `(() => { ${link}.click(); return true })()`,
      screenPending: `(() => {
        const text = document.querySelector('${VIEW}')?.innerText ?? ''
        return text.includes(${JSON.stringify(app)}) && text.includes(${JSON.stringify(text)})
          ? null
          : 'app detail not rendered from the sidebar'
      })()`
    }
  }
  return null
}
