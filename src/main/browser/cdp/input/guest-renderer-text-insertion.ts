import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import { iterateBrowserTextInsertionChunks } from '../../../../shared/browser/automation/browser-text-insertion-chunks'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import type { BrowserPasteRequest } from '../../../../shared/rpc-contract/browser/browser-params'
import { BrowserError } from '../../browser-error'
import {
  readRecord,
  readString,
  settle,
  settleWithin,
  type FrameSessionOwner,
  type GuestSessionCdpSender
} from './guest-frame-input-sessions'
import { resolveFocusedFrameRoute } from './guest-focused-frame-route'

const INSERT_TIMEOUT_MS = 10_000
const INSERT_WORLD_NAME = 'orca-guest-text-insertion'

const insertionScript = (
  text: string,
  expiresAt: number,
  requireFrameFocus: boolean,
  guard?: { capture: string } | { fieldToken: string }
): string => `(() => {
  const expiresAt = ${expiresAt}
  const text = ${JSON.stringify(text)}
  const focusedField = () => {
    if (${requireFrameFocus} && !document.hasFocus()) return null
    let doc = document
    for (let depth = 0; depth < 64; depth++) {
      let field = doc.activeElement
      while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement
      if (!field) return null
      if (field.tagName === 'IFRAME' || field.tagName === 'FRAME') {
        doc = field.contentDocument
        if (!doc) return null
        continue
      }
      if (field.disabled || field.readOnly) return null
      const editable = field.isContentEditable || field.tagName === 'TEXTAREA' ||
        (field.tagName === 'INPUT' && ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(field.type))
      return editable ? { doc, field } : null
    }
    return null
  }
  if (Date.now() >= expiresAt) return 'expired'
  const target = focusedField()
  if (!target) return 'unavailable'
  const guard = ${JSON.stringify(guard) ?? 'null'}
  if (guard) {
    const tokens = globalThis.orcaPasteFields ??= new WeakMap()
    if (guard.capture) {
      if (!tokens.has(target.field)) tokens.set(target.field, guard.capture)
      return tokens.get(target.field)
    }
    if (tokens.get(target.field) !== guard.fieldToken) return 'unavailable'
  }
  const event = new InputEvent('beforeinput', {
    bubbles: true, composed: true, cancelable: true, inputType: 'insertText', data: text
  })
  if (!target.field.dispatchEvent(event)) return 'cancelled'
  // Page handlers can move focus, navigate, or block beyond the deadline.
  const current = focusedField()
  if (!current || current.field !== target.field || current.doc !== target.doc) return 'unavailable'
  if (Date.now() >= expiresAt) return 'expired'
  return Document.prototype.execCommand.call(target.doc, 'insertText', false, text) ? 'inserted' : 'unavailable'
})()`

/** Bind edits to this document's isolated world, so navigation invalidates queued work. */
export async function prepareGuestTextInsertion(
  send: GuestSessionCdpSender,
  focusedContextId?: number
): Promise<(webContents: WebContents, text: string) => Promise<void>> {
  if (focusedContextId !== undefined) {
    // Virtual page focus preserves background input while hasFocus fences a stale child route.
    await emulateFrameFocus(send)
    return (webContents, text) => insertGuestText(webContents, send, focusedContextId, text, true)
  }
  const contextId = await insertionWorld(send)
  return (webContents, text) => insertGuestText(webContents, send, contextId, text, false)
}

async function emulateFrameFocus(send: GuestSessionCdpSender): Promise<void> {
  const emulated = await settle(send('Emulation.setFocusEmulationEnabled', { enabled: true }))
  if (emulated.outcome !== 'ok') {
    throw unavailableError()
  }
}

async function insertionWorld(send: GuestSessionCdpSender): Promise<number> {
  const tree = await settleWithin(send('Page.getFrameTree', {}), null)
  const frameId = readString(readRecord(readRecord(tree, 'frameTree'), 'frame'), 'id')
  const world = frameId
    ? await settleWithin(
        send('Page.createIsolatedWorld', { frameId, worldName: INSERT_WORLD_NAME }),
        null
      )
    : null
  const contextId =
    world && typeof world === 'object' && 'executionContextId' in world
      ? world.executionContextId
      : null
  if (typeof contextId !== 'number') {
    throw unavailableError()
  }
  return contextId
}

export async function prepareFocusedFieldPaste(
  owner: FrameSessionOwner,
  send: GuestSessionCdpSender
) {
  const route = await resolveFocusedFrameRoute(owner, send)
  if (route.kind === 'unknown') {
    throw new BrowserError('browser_input_target_unavailable', 'The focused frame is unavailable.')
  }
  const sessionId = route.kind === 'session' ? route.sessionId : undefined
  const frameSend: GuestSessionCdpSender = (method, params) => send(method, params, sessionId)
  return (paste: BrowserPasteRequest, assertTarget: () => void | Promise<void>) =>
    pasteIntoFocusedField(
      frameSend,
      paste,
      assertTarget,
      route.contextId,
      sessionId !== undefined || route.contextId !== undefined
    )
}

/** Capture and compare the DOM node in an isolated world, including before each paste chunk. */
async function pasteIntoFocusedField(
  send: GuestSessionCdpSender,
  paste: BrowserPasteRequest,
  assertTarget: () => void | Promise<void>,
  focusedContextId?: number,
  requireFrameFocus = false
): Promise<{ fieldToken: string } | { inserted: true }> {
  if (requireFrameFocus) {
    await emulateFrameFocus(send)
  }
  const contextId = focusedContextId ?? (await insertionWorld(send))
  const evaluate = async (text: string, guard: { capture: string } | { fieldToken: string }) => {
    await assertTarget()
    const result = await withTimeout(
      send('Runtime.evaluate', {
        contextId,
        expression: insertionScript(text, Date.now() + INSERT_TIMEOUT_MS, requireFrameFocus, guard),
        returnByValue: true
      }),
      INSERT_TIMEOUT_MS,
      null
    )
    if (!result || readRecord(result, 'result')?.value === 'expired') {
      throw timeoutError()
    }
    return readRecord(result, 'result')?.value
  }
  if (paste === 'capture') {
    const fieldToken = await evaluate('', { capture: randomUUID() })
    if (typeof fieldToken !== 'string' || fieldToken.length !== 36) {
      throw unavailableError()
    }
    return { fieldToken }
  }
  for (const chunk of iterateBrowserTextInsertionChunks(paste.text)) {
    const result = await evaluate(chunk, { fieldToken: paste.fieldToken })
    if (result !== 'inserted' && result !== 'cancelled') {
      throw unavailableError()
    }
  }
  return { inserted: true }
}

function unavailableError(): BrowserError {
  return new BrowserError(
    'browser_input_target_unavailable',
    'The browser page has no focused editable element to receive text, so it was not sent. Focus a field first.'
  )
}

function timeoutError(): BrowserError {
  return new BrowserError('browser_timeout', 'The browser page did not confirm the text in time.')
}

async function insertGuestText(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  contextId: number,
  text: string,
  requireFrameFocus: boolean
): Promise<void> {
  const expiresAt = Date.now() + INSERT_TIMEOUT_MS
  let stop = (): void => {}
  const abandoned = new Promise<never>((_resolve, reject) => {
    const fail = (): void =>
      reject(
        new BrowserError(
          'browser_error',
          'The browser page crashed or closed before it confirmed the text.'
        )
      )
    const timer = setTimeout(() => reject(timeoutError()), INSERT_TIMEOUT_MS)
    webContents.once('render-process-gone', fail)
    webContents.once('destroyed', fail)
    stop = () => {
      clearTimeout(timer)
      webContents.removeListener('render-process-gone', fail)
      webContents.removeListener('destroyed', fail)
    }
  })
  try {
    const response = await Promise.race([
      send('Runtime.evaluate', {
        expression: insertionScript(text, expiresAt, requireFrameFocus),
        contextId,
        returnByValue: true
      }).catch(() => {
        throw unavailableError()
      }),
      abandoned
    ])
    const outcome = readRecord(response, 'result')?.value
    if (outcome === 'expired') {
      throw timeoutError()
    }
    if (outcome !== 'inserted' && outcome !== 'cancelled') {
      throw unavailableError()
    }
  } finally {
    stop()
  }
}
