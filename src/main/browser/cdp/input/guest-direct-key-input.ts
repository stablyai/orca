import { assertExpectedPageUrlForStep } from './browser-expected-page-url'
import type { WebContents } from 'electron'
import type { AgentInputFocusGuard } from './agent-input-focus-guard'
import { BrowserError } from '../../browser-error'
import { withAgentInputInjection } from './agent-input-injection'
import { resolveFocusedFrameRoute } from './guest-focused-frame-route'
import { prepareGuestTextInsertion } from './guest-renderer-text-insertion'
import {
  readRecord,
  readString,
  settle,
  settleWithin,
  type GuestSessionCdpSender,
  sendFrameSessionInput
} from './guest-frame-input-sessions'
import { planCdpKeyEvent, type GuestEditCommand } from './guest-key-event-plan'
import { guestHtmlFullscreenExit } from '../../../window/presentation/webview-html-fullscreen-escape'
import {
  assertRemoteCliPageAccess,
  trackRemoteCliInput
} from '../../routing/input-ownership/remote-cli-page-admission'

// Main-session CDP keys follow window focus; guest widget events protect the user's input (#20595).

// Offscreen and headless pages lack a host frame tree, so CDP already targets them.
export function isEmbeddedGuest(webContents: WebContents): boolean {
  return webContents.getType() === 'webview'
}

// Wait for widget input handling before callers read its effects, matching CDP behavior.
async function waitForPageToHandleInput(send: GuestSessionCdpSender): Promise<void> {
  await settleWithin(
    send('Runtime.evaluate', {
      // MessageChannel avoids hidden-page timer throttling.
      expression:
        'new Promise((resolve) => { const channel = new MessageChannel(); channel.port1.onmessage = () => resolve(); channel.port2.postMessage(0) })',
      awaitPromise: true
    }),
    null
  )
}

/** Asks, once the page has handled the next key, whether it left the key's default action to the browser. */
async function watchKeyDefault(
  send: GuestSessionCdpSender,
  contextId: number | undefined
): Promise<() => Promise<boolean>> {
  const watching = await settleWithin(
    send('Runtime.evaluate', {
      // awaitPromise takes only a native promise, which an async function returns even if the page replaced Promise.
      expression:
        '(async () => await new Promise((resolve) => addEventListener("keydown", function seen(event) { if (!event.isTrusted) return; removeEventListener("keydown", seen, true); const channel = new MessageChannel(); channel.port1.onmessage = () => resolve(event.defaultPrevented); channel.port2.postMessage(0) }, true)))()',
      ...(contextId ? { contextId } : {})
    }),
    null
  )
  const promiseObjectId = readString(readRecord(watching, 'result'), 'objectId')
  return async () => {
    const answer = promiseObjectId
      ? await settleWithin(
          send('Runtime.awaitPromise', { promiseObjectId, returnByValue: true }),
          null
        )
      : null
    // No answer means that the page kept the key from the listener, so it is the page's own.
    return readRecord(answer, 'result')?.value === false
  }
}

async function runEditCommand(
  webContents: WebContents,
  command: GuestEditCommand,
  send: GuestSessionCdpSender,
  contextId: number | undefined
): Promise<void> {
  // Access may be revoked while awaiting page input handling.
  assertRemoteCliPageAccess(webContents.id)
  switch (command) {
    case 'copy':
      webContents.copy()
      return
    case 'cut':
      webContents.cut()
      return
    case 'paste':
      webContents.paste()
      return
    case 'delete':
      webContents.delete()
      return
    case 'undo':
    case 'redo':
    case 'selectAll': {
      // Electron's own methods edit nothing in a page without focus, where an agent usually works.
      const expression = `document.execCommand(${JSON.stringify(command)})`
      const params = { expression, userGesture: true, ...(contextId ? { contextId } : {}) }
      await settle(send('Runtime.evaluate', params))
    }
  }
}

const NO_FOCUS_GUARD: AgentInputFocusGuard = async () => () => {}

export function pageInputRouteUnavailableError(): BrowserError {
  return new BrowserError(
    'browser_input_target_unavailable',
    'Input could not be routed directly to the browser page, so it was not sent.'
  )
}

// Cross-site frame sessions route CDP input without borrowing user focus.
async function sendToFrameSession(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  sessionId: string,
  method: string,
  params: Record<string, unknown>
): Promise<unknown> {
  return await withAgentInputInjection(
    webContents,
    () => sendFrameSessionInput(webContents, send, sessionId, method, params),
    { keyboard: method === 'Input.dispatchKeyEvent' }
  )
}

const fullscreenEscapesAwaitingKeyUp = new WeakSet<WebContents>()

/** Agent keys skip Chromium's own fullscreen Escape, so take a plain Escape from the page and exit here. */
export function consumeGuestFullscreenEscape(
  webContents: WebContents,
  params: Record<string, unknown>
): boolean {
  if (params.key !== 'Escape') {
    return false
  }
  if (params.type === 'keyUp') {
    return fullscreenEscapesAwaitingKeyUp.delete(webContents)
  }
  if (params.type !== 'keyDown' && params.type !== 'rawKeyDown') {
    return false
  }
  fullscreenEscapesAwaitingKeyUp.delete(webContents)
  const exitFullscreen = params.modifiers ? undefined : guestHtmlFullscreenExit(webContents)
  if (!exitFullscreen) {
    return false
  }
  assertRemoteCliPageAccess(webContents.id)
  assertExpectedPageUrlForStep()
  exitFullscreen()
  fullscreenEscapesAwaitingKeyUp.add(webContents)
  return true
}

/** Guest input must target its widget or frame session without borrowing window focus. */
export async function dispatchPageKeyEvent(
  webContents: WebContents,
  params: Record<string, unknown>,
  send: GuestSessionCdpSender,
  guardFocus: AgentInputFocusGuard = NO_FOCUS_GUARD
): Promise<unknown> {
  return await dispatchPageKeyEvents(webContents, [params], send, guardFocus)
}

const isTabDown = (params: Record<string, unknown>): boolean =>
  params.key === 'Tab' && (params.type === 'keyDown' || params.type === 'rawKeyDown')

/** Deliver a run of key events along one focus route; callers split runs where focus may move. */
export async function dispatchPageKeyEvents(
  webContents: WebContents,
  requestedEvents: readonly Record<string, unknown>[],
  send: GuestSessionCdpSender,
  guardFocus: AgentInputFocusGuard = NO_FOCUS_GUARD
): Promise<unknown> {
  let result: unknown = {}
  if (!isEmbeddedGuest(webContents)) {
    assertExpectedPageUrlForStep()
    for (const params of requestedEvents) {
      result = await send('Input.dispatchKeyEvent', params)
    }
    return result
  }
  const events = requestedEvents.filter(
    (params) => !consumeGuestFullscreenEscape(webContents, params)
  )
  if (events.length === 0) {
    return result
  }
  let start = 0
  let route = await resolveFocusedFrameRoute(webContents, send)
  // Once per run, after finding the route: a page that rewrites its URL per key still types its run.
  assertExpectedPageUrlForStep()
  // A frame's key handler can move focus to another frame, so each key finds its route again.
  while (route.kind === 'session') {
    const keyUp = events.findIndex((params, index) => index >= start && params.type === 'keyUp')
    const end = keyUp === -1 ? events.length : keyUp + 1
    const key = events.slice(start, end)
    // Tab from the last frame field can escape into Orca's window.
    const release = key.some(isTabDown) ? await guardFocus() : () => {}
    try {
      for (const params of key) {
        result = await sendToFrameSession(
          webContents,
          send,
          route.sessionId,
          'Input.dispatchKeyEvent',
          params
        )
      }
    } finally {
      release()
    }
    if (end >= events.length) {
      return result
    }
    start = end
    route = await resolveFocusedFrameRoute(webContents, send)
  }
  const remaining = events.slice(start)
  const plans = remaining.map((params) => planCdpKeyEvent(params))
  if (route.kind === 'widget' && plans.every((plan) => plan !== null)) {
    const { contextId } = route
    // Tab from the last page field can escape into Orca's window.
    const release = remaining.some(isTabDown) ? await guardFocus() : () => {}
    try {
      await withAgentInputInjection(webContents, async () => {
        // One page round trip settles the whole run; edit commands must see the keys before them.
        let unsettled = false
        for (const [index, plan] of plans.entries()) {
          // Widget events bypass CDP send, so track held keys here.
          await trackRemoteCliInput(
            webContents.id,
            'Input.dispatchKeyEvent',
            remaining[index],
            async () => {
              const isLeftToBrowser =
                plan.commands.length > 0 ? await watchKeyDefault(send, contextId) : null
              for (const event of plan.events) {
                webContents.sendInputEvent(event)
              }
              unsettled ||= plan.events.length > 0
              if (isLeftToBrowser) {
                await waitForPageToHandleInput(send)
                unsettled = false
                // An editor with its own shortcut would lose what it just selected or undid.
                if (await isLeftToBrowser()) {
                  for (const command of plan.commands) {
                    await runEditCommand(webContents, command, send, contextId)
                  }
                }
              }
            }
          )
        }
        if (unsettled) {
          await waitForPageToHandleInput(send)
        }
      })
    } finally {
      release()
    }
    return {}
  }
  throw pageInputRouteUnavailableError()
}

export type TextInsertionRoute = {
  deliver: (params: Record<string, unknown>) => Promise<unknown>
}

/** Guest edits target their renderer without borrowing window focus. */
export async function routePageTextInsertion(
  webContents: WebContents,
  send: GuestSessionCdpSender
): Promise<TextInsertionRoute> {
  const sendText = (insertParams: Record<string, unknown>): Promise<unknown> =>
    send('Input.insertText', insertParams)
  if (!isEmbeddedGuest(webContents)) {
    return { deliver: sendText }
  }
  const route = await resolveFocusedFrameRoute(webContents, send)
  if (route.kind === 'session') {
    const { sessionId } = route
    return {
      deliver: (insertParams) =>
        sendToFrameSession(webContents, send, sessionId, 'Input.insertText', insertParams)
    }
  }
  if (route.kind === 'widget' && route.hasFocusedLocalFrame) {
    const insertText = await prepareGuestTextInsertion(send, route.contextId)
    return {
      deliver: (insertParams) =>
        withAgentInputInjection(
          webContents,
          async () => {
            assertExpectedPageUrlForStep()
            if (typeof insertParams.text !== 'string') {
              throw new BrowserError('invalid_argument', 'Browser text must be a string')
            }
            await insertText(webContents, insertParams.text)
            return {}
          },
          { keyboard: false }
        )
    }
  }
  if (route.kind === 'unknown') {
    throw pageInputRouteUnavailableError()
  }
  throw new BrowserError(
    'browser_input_target_unavailable',
    'The browser page has no focused element to receive text, so it was not sent. Focus a field first.'
  )
}
