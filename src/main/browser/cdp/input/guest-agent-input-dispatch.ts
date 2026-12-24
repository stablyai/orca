import type { WebContents } from 'electron'
import {
  enablePageFocusEmulation,
  isFocusRoutedCdpInput,
  isFocusTakingCdpInput,
  type AgentInputFocusGuard
} from './agent-input-focus-guard'
import {
  consumeGuestFullscreenEscape,
  dispatchPageKeyEvent,
  isEmbeddedGuest,
  pageInputRouteUnavailableError
} from './guest-direct-key-input'
import type { GuestSessionCdpSender } from './guest-frame-input-sessions'
import { withAgentInputInjection } from './agent-input-injection'

/** One agent `Input.*` command, delivered without taking the user's keyboard focus (#20595). */
export async function dispatchGuestAgentInput(input: {
  webContents: WebContents
  method: string
  params: Record<string, unknown>
  sessionId: string | undefined
  send: GuestSessionCdpSender
  guardFocus: AgentInputFocusGuard
}): Promise<unknown> {
  const { webContents, method, params, sessionId, send, guardFocus } = input
  if (method === 'Input.dispatchKeyEvent' && !sessionId) {
    return await dispatchPageKeyEvent(webContents, params, send, guardFocus)
  }
  if (method === 'Input.dispatchKeyEvent' && consumeGuestFullscreenEscape(webContents, params)) {
    return {}
  }
  if (!isEmbeddedGuest(webContents)) {
    // Popup and serve pages never borrow native focus, so emulate it as the bridge does.
    if (isFocusTakingCdpInput(method, params)) {
      await enablePageFocusEmulation(send)
    }
    return await send(method, params, sessionId)
  }
  const deliver = (): Promise<unknown> =>
    withAgentInputInjection(webContents, () => send(method, params, sessionId), {
      keyboard: method === 'Input.dispatchKeyEvent'
    })
  if (!sessionId && isFocusRoutedCdpInput(method)) {
    throw pageInputRouteUnavailableError()
  }
  if (!isFocusTakingCdpInput(method, params)) {
    return await deliver()
  }
  // Emulate page focus while the pane guards and restores user focus.
  await enablePageFocusEmulation(send)
  const release = await guardFocus()
  try {
    return await deliver()
  } finally {
    release()
  }
}
