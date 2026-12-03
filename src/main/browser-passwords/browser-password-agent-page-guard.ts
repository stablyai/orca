/**
 * Keeps a saved password Orca filled for an agent away from that agent's own page tools.
 *
 * Two facts per browser tab (keyed by its webContents id):
 * - tainted: the agent ran its own script here, so the document may hold code that would read a
 *   password the moment Orca fills it. `eval` and `wait --fn` taint the current document only;
 *   `exec` taints the whole tab, since agent-browser's raw commands can leave init scripts, routes,
 *   HAR recordings or traces that survive a page load.
 * - filled: Orca put a saved password into this document; until the tab loads a new document the
 *   agent may not run script or read field values here.
 *
 * Both checks and both marks run synchronously, so a script command and a fill can never both pass.
 */
import { webContents as electronWebContents } from 'electron'
import { BrowserError } from '../browser/browser-error'

export type BrowserPasswordAgentScriptKind = 'eval' | 'exec' | 'wait-fn'

type PageGuard = {
  scriptRanInDocument: boolean
  execRanInTab: boolean
  filled: boolean
}

export const BROWSER_PASSWORD_FILLED_PAGE_CODE = 'browser_password_filled'

const pages = new Map<number, PageGuard>()

function guardFor(webContentsId: number): PageGuard {
  const existing = pages.get(webContentsId)
  if (existing) {
    return existing
  }
  const guard: PageGuard = { scriptRanInDocument: false, execRanInTab: false, filled: false }
  pages.set(webContentsId, guard)
  watchDocument(webContentsId)
  return guard
}

function watchDocument(webContentsId: number): void {
  const contents = electronWebContents?.fromId?.(webContentsId)
  if (!contents || contents.isDestroyed()) {
    return
  }
  // `did-navigate` fires for main-frame cross-document commits only; in-page routes keep the document.
  contents.on('did-navigate', () => browserPasswordAgentDocumentChanged(webContentsId))
  contents.once('destroyed', () => pages.delete(webContentsId))
}

/** A new document replaced the old one: its script and filled fields are gone with it. */
export function browserPasswordAgentDocumentChanged(webContentsId: number): void {
  const guard = pages.get(webContentsId)
  if (guard) {
    guard.scriptRanInDocument = false
    guard.filled = false
  }
}

function filledError(what: string): BrowserError {
  return new BrowserError(
    BROWSER_PASSWORD_FILLED_PAGE_CODE,
    `${what} is blocked on this page because Orca filled a saved password into it. It is allowed again after the page loads a new document (for example after the sign-in submits).`
  )
}

/**
 * Call right before agent script runs in a tab: refuses it after a fill, otherwise records it.
 * Synchronous on purpose, with no await between this and sending the script to the page.
 */
export function claimBrowserPasswordAgentScript(
  webContentsId: number,
  kind: BrowserPasswordAgentScriptKind
): void {
  const guard = guardFor(webContentsId)
  if (guard.filled) {
    throw filledError(kind === 'wait-fn' ? '`wait --fn`' : `\`${kind}\``)
  }
  guard.scriptRanInDocument = true
  if (kind === 'exec') {
    guard.execRanInTab = true
  }
}

/** Refuses an agent read that could return a field's value (or record one) after a fill. */
export function assertBrowserPasswordAgentMayRead(webContentsId: number, what: string): void {
  if (pages.get(webContentsId)?.filled) {
    throw filledError(what)
  }
}

/** Why the tab is unsafe for a fill right now, or null when it is safe. */
export function browserPasswordAgentTaint(webContentsId: number): string | null {
  const guard = pages.get(webContentsId)
  if (guard?.execRanInTab) {
    return '`orca browser exec` ran in this tab, and its scripts, routes or recordings can outlive a page load. Open the site in a new tab and run login there.'
  }
  if (guard?.scriptRanInDocument) {
    return 'Agent script (`eval` or `wait --fn`) ran in this page. Reload the page or open it again, then run login before any script.'
  }
  return null
}

/** Marks a fill just before the password leaves main; the same tick as the last taint check. */
export function markBrowserPasswordAgentFilled(webContentsId: number): void {
  guardFor(webContentsId).filled = true
}

/** The preload answered that it wrote no password, so the page holds nothing to protect. */
export function clearBrowserPasswordAgentFilled(webContentsId: number): void {
  const guard = pages.get(webContentsId)
  if (guard) {
    guard.filled = false
  }
}

export function resetBrowserPasswordAgentPageGuardsForTests(): void {
  pages.clear()
}
