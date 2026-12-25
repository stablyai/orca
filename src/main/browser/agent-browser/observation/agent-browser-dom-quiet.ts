import type { WebContents } from 'electron'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { readRemoteCliAdmittedPage } from '../../routing/input-ownership/remote-cli-page-admission'

const QUIET_MS = 100
// Clear of Electron's 999, extension worlds and the 1207/1209-1213/1998/1999 Orca already uses.
const DOM_QUIET_WORLD_ID = 1_208

// Resolves true once the DOM went quietMs without mutations, false at the cap.
const DOM_QUIET_PROBE = `(quietMs, capMs) => new Promise((resolve) => {
  let quiet
  const done = (settled) => { observer.disconnect(); clearTimeout(quiet); clearTimeout(cap); resolve(settled) }
  const observer = new MutationObserver(() => { clearTimeout(quiet); quiet = setTimeout(() => done(true), quietMs) })
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  quiet = setTimeout(() => done(true), quietMs)
  const cap = setTimeout(() => done(false), capMs)
})`

/** A blocking dialog or the budget ends the probe false. */
export function waitForDomQuiet(guest: WebContents, budgetMs: number): Promise<boolean> {
  if (budgetMs <= 0 || guest.isDestroyed()) {
    return Promise.resolve(false)
  }
  const code = `(${DOM_QUIET_PROBE})(${QUIET_MS}, ${budgetMs})`
  const probe = readRemoteCliAdmittedPage(guest.id, () =>
    guest.executeJavaScriptInIsolatedWorld(DOM_QUIET_WORLD_ID, [{ code }])
  ).then((settled) => settled === true)
  return withTimeout(probe, budgetMs, false)
}
