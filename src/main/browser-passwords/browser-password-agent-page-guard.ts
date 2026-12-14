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
 * "A new document" is checked, not assumed: going back can show the very document Orca filled
 * again, restored whole from Chromium's back/forward cache (fields and the page's own memory). So
 * once a tab had a fill, every document it shows afterwards is asked whether Orca filled it, and
 * script and value reads wait for the answer (see browser-password-agent-document.ts). A document
 * that does not answer, asked twice, is treated as that one until the tab loads another document.
 *
 * Both checks and both marks run synchronously, so a script command and a fill can never both pass.
 *
 * The filled value itself is kept beside this, in memory, until the app quits, so every reply an
 * agent gets is scrubbed of it (browser-password-agent-filled-values.ts).
 */
import { webContents as electronWebContents } from 'electron'
import { BrowserError } from '../browser/browser-error'
import { askBrowserPasswordAgentDocument } from './browser-password-agent-document-query'
import {
  rememberBrowserPasswordAgentFilledValue,
  resetBrowserPasswordAgentFilledValuesForTests
} from './browser-password-agent-filled-values'

export type BrowserPasswordAgentScriptKind = 'eval' | 'exec' | 'wait-fn'

type PageGuard = {
  scriptRanInDocument: boolean
  execRanInTab: boolean
  /** The document check said Orca filled this document. */
  filled: boolean
  /**
   * Each fill sent into this document that has not answered it wrote no password. Kept per fill so
   * one login's no-write answer never lifts another login's protection.
   */
  fills: Set<number>
  /** Set by a fill and kept for the tab's life: any later document may be that one restored. */
  fillMayBeInHistory: boolean
  /** The document check in flight, if any; reads are refused until it answers. */
  pendingDocumentCheck: number | null
  /** The document check got no answer: this may be the filled document, so reads stay refused. */
  documentUnanswered: boolean
  /** Blocks begun in the tab (a fill, a document check), so a block that came and went is seen. */
  blocks: number
}

/** True when the tab's current document says Orca filled it, false when not, null on no answer. */
export type BrowserPasswordAgentDocumentCheck = (webContentsId: number) => Promise<boolean | null>

export const BROWSER_PASSWORD_FILLED_PAGE_CODE = 'browser_password_filled'

const pages = new Map<number, PageGuard>()
let documentCheck: BrowserPasswordAgentDocumentCheck = askBrowserPasswordAgentDocument
let nextDocumentCheck = 1
let nextFill = 1
// Why one more: a renderer busy past the reply timeout once usually answers the next question.
const DOCUMENT_CHECK_TRIES = 2

function guardFor(webContentsId: number): PageGuard {
  const existing = pages.get(webContentsId)
  if (existing) {
    return existing
  }
  const guard: PageGuard = {
    scriptRanInDocument: false,
    execRanInTab: false,
    filled: false,
    fills: new Set(),
    fillMayBeInHistory: false,
    pendingDocumentCheck: null,
    documentUnanswered: false,
    blocks: 0
  }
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
  // The filled values stay: another tab or a reply still on its way can carry them.
  contents.once('destroyed', () => pages.delete(webContentsId))
}

/**
 * Another document became current. Script the agent ran stays with the old one. Whether a filled
 * password left with it is asked of the new document whenever the tab had a fill.
 */
export function browserPasswordAgentDocumentChanged(webContentsId: number): void {
  const guard = pages.get(webContentsId)
  if (!guard) {
    return
  }
  guard.scriptRanInDocument = false
  guard.filled = false
  guard.fills.clear()
  guard.pendingDocumentCheck = null
  guard.documentUnanswered = false
  if (!guard.fillMayBeInHistory) {
    return
  }
  const check = nextDocumentCheck++
  guard.pendingDocumentCheck = check
  guard.blocks += 1
  void checkDocument(webContentsId, guard, check)
}

async function checkDocument(
  webContentsId: number,
  guard: PageGuard,
  check: number
): Promise<void> {
  for (let tries = 0; tries < DOCUMENT_CHECK_TRIES; tries++) {
    const vaultFilled = await documentCheck(webContentsId).catch(() => null)
    // A later navigation owns the guard now.
    if (guard.pendingDocumentCheck !== check) {
      return
    }
    if (vaultFilled !== null) {
      guard.pendingDocumentCheck = null
      guard.filled = vaultFilled
      return
    }
  }
  guard.pendingDocumentCheck = null
  // No answer is not a no: a slow or stuck renderer may hold the filled document. The next
  // document the tab loads is asked afresh, so this lasts only as long as this document.
  guard.documentUnanswered = true
}

function filledError(what: string, guard: PageGuard): BrowserError {
  if (guard.pendingDocumentCheck !== null && !guard.filled && guard.fills.size === 0) {
    return new BrowserError(
      BROWSER_PASSWORD_FILLED_PAGE_CODE,
      `${what} is blocked for a moment: this tab had a saved password filled, and Orca is checking that the page it just showed is not that one. Try again in a second.`
    )
  }
  if (guard.documentUnanswered && !guard.filled && guard.fills.size === 0) {
    return new BrowserError(
      BROWSER_PASSWORD_FILLED_PAGE_CODE,
      `${what} is blocked on this page: this tab had a saved password filled, and the page did not answer whether it is the one Orca filled. It is allowed again after the tab loads another page.`
    )
  }
  return new BrowserError(
    BROWSER_PASSWORD_FILLED_PAGE_CODE,
    `${what} is blocked on this page because Orca filled a saved password into it. It is allowed again after the page loads a new document (for example after the sign-in submits).`
  )
}

function isBlocked(guard: PageGuard): boolean {
  return (
    guard.filled ||
    guard.fills.size > 0 ||
    guard.pendingDocumentCheck !== null ||
    guard.documentUnanswered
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
  if (isBlocked(guard)) {
    throw filledError(kind === 'wait-fn' ? '`wait --fn`' : `\`${kind}\``, guard)
  }
  guard.scriptRanInDocument = true
  if (kind === 'exec') {
    guard.execRanInTab = true
  }
}

/** Refuses an agent read that could return a field's value (or record one) after a fill. */
export function assertBrowserPasswordAgentMayRead(webContentsId: number, what: string): void {
  const guard = pages.get(webContentsId)
  if (guard && isBlocked(guard)) {
    throw filledError(what, guard)
  }
}

/**
 * True while a fill blocks agent reads in the tab: for what streams the page's pixels to an agent
 * (a screencast), which withholds each frame while this holds instead of failing a command.
 */
export function browserPasswordAgentPageBlocked(webContentsId: number): boolean {
  const guard = pages.get(webContentsId)
  return guard !== undefined && isBlocked(guard)
}

/**
 * How many blocks began in the tab. A screencast compares it between frames: a frame the page drew
 * during a block can still be on its way after the block ends.
 */
export function browserPasswordAgentPageBlockCount(webContentsId: number): number {
  return pages.get(webContentsId)?.blocks ?? 0
}

/**
 * Runs an agent capture of the page's pixels (screenshot, PDF) only while no fill blocks the page,
 * checked before and after, so a fill that lands mid-capture drops the image. Pixels are refused,
 * not scrubbed: a "show password" button or a page script can draw the value anywhere on it.
 */
export async function captureUnlessBrowserPasswordAgentFilled<T>(
  webContentsId: number,
  what: string,
  capture: () => Promise<T>
): Promise<T> {
  assertBrowserPasswordAgentMayRead(webContentsId, what)
  const result = await capture()
  assertBrowserPasswordAgentMayRead(webContentsId, what)
  return result
}

/**
 * `get` properties that never return a form field's value or markup. Any other one, `html`, `attr`
 * and `text` included, can: React mirrors an input's value into its `value` attribute, so a filled
 * password shows up in the page's HTML, and a page script can copy it into visible text.
 */
const VALUE_FREE_GETTERS: ReadonlySet<string> = new Set(['title', 'url', 'count', 'box'])

/** Pseudo-classes that test where an element is or its state, never its value or text. */
const STATE_PSEUDO_CLASS =
  /:(?:(?:first|last|only)-(?:child|of-type)|nth-(?:child|of-type)\([\dn+\s-]*\)|enabled|disabled|checked|focus|visible)/g
const PLAIN_SELECTOR_TEXT = /^[\w\s#.*>+~,-]*$/

/**
 * A snapshot ref, or a CSS selector by tag, id, class and position only. Anything else (an
 * attribute test like `input[value^="a"]`, `:has()`, a text or XPath engine) could ask whether a
 * filled password starts with a guessed character, and the answer is a count or a yes/no that no
 * reply scrub can hide.
 */
function isPlainSelector(selector: string): boolean {
  return (
    /^(?:@|ref=)?e\d+$/.test(selector) ||
    PLAIN_SELECTOR_TEXT.test(selector.replace(STATE_PSEUDO_CLASS, ''))
  )
}

/**
 * Refuses, after a fill, a selector that could test a field's value or the page's text. `what` names
 * the command (`` `get count` ``, `` `is visible` ``, `` `wait` ``). Refs and plain selectors pass.
 */
export function assertBrowserPasswordAgentMayMatch(
  webContentsId: number,
  what: string,
  selector: string | undefined
): void {
  if (selector !== undefined && !isPlainSelector(selector)) {
    assertBrowserPasswordAgentMayRead(
      webContentsId,
      `${what} with an attribute, text or XPath selector (use a snapshot ref, or a tag, id or class selector)`
    )
  }
}

/**
 * Checks an agent `wait` condition against the page guard: `--fn` runs a page script, and `--url`,
 * `--text` and an attribute, text or XPath selector can test a filled password.
 */
export function assertBrowserPasswordAgentMayWait(
  webContentsId: number,
  condition: { fn?: string; selector?: string; url?: string; text?: string } | undefined
): void {
  if (condition?.fn) {
    claimBrowserPasswordAgentScript(webContentsId, 'wait-fn')
  }
  assertBrowserPasswordAgentMayMatch(webContentsId, '`wait`', condition?.selector)
  if (condition?.url) {
    // Why: the page URL can hold a filled password a page script copied into it, and a glob
    // that matches or times out tests a guess at it.
    assertBrowserPasswordAgentMayRead(webContentsId, '`wait --url`')
  }
  if (condition?.text) {
    // Why: the page's text can hold a filled password a page script copied out of its field.
    assertBrowserPasswordAgentMayRead(webContentsId, '`wait --text`')
  }
}

/** Refuses an agent `get` that could return a filled password or test it through its selector. */
export function assertBrowserPasswordAgentMayGet(
  webContentsId: number,
  what: string,
  selector?: string
): void {
  if (!VALUE_FREE_GETTERS.has(what)) {
    assertBrowserPasswordAgentMayRead(webContentsId, `\`get ${what}\``)
    return
  }
  assertBrowserPasswordAgentMayMatch(webContentsId, `\`get ${what}\``, selector)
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

/**
 * Marks a fill just before the password leaves main; the same tick as the last taint check. Returns
 * this fill's mark, for `clearBrowserPasswordAgentFilled` if the preload wrote no password. The value
 * is kept for reply scrubbing until the app quits, even if this fill wrote nothing.
 */
export function markBrowserPasswordAgentFilled(webContentsId: number, password: string): number {
  const guard = guardFor(webContentsId)
  rememberBrowserPasswordAgentFilledValue(password)
  const fill = nextFill++
  guard.fills.add(fill)
  guard.fillMayBeInHistory = true
  guard.blocks += 1
  return fill
}

/**
 * The preload answered that this fill wrote no password. Only its own mark goes: another fill, or a
 * document check still out, keeps protecting the page.
 */
export function clearBrowserPasswordAgentFilled(webContentsId: number, fill: number): void {
  pages.get(webContentsId)?.fills.delete(fill)
}

export function resetBrowserPasswordAgentPageGuardsForTests(
  check: BrowserPasswordAgentDocumentCheck = askBrowserPasswordAgentDocument
): void {
  pages.clear()
  resetBrowserPasswordAgentFilledValuesForTests()
  documentCheck = check
}
