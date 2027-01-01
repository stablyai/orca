import type { WebContents } from 'electron'
import { forgetFrameDrag, sendFrameDragInput } from './cross-site-frame-html-drag'
import { endWithFrameSession } from './cross-site-frame-session-end'
import { frameIdOfSession, type GuestSessionCdpSender } from './guest-frame-input-sessions'
import type { FrameMapping } from './cross-site-frame-geometry'
import { assertRemoteCliPageAccess } from '../../routing/input-ownership/remote-cli-page-admission'
import { capturingRoute, sendCapturingInput } from './pressed-pointer-route'

/** Puts a point of the page off the frame, as nothing here tells where the frame is. */
const OFF_FRAME: FrameMapping = {
  rows: [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 1]
  ],
  offset: { x: 1, y: 1 }
}

/**
 * Mouse input that a client sends straight to a cross-site frame's session. Orca delivers a drag
 * that starts there, as it does for page input: Chromium would hand it to the OS, where it hangs on
 * the user's own mouse.
 */
export async function sendFrameSessionMouseInput(
  webContents: WebContents,
  sendCommand: GuestSessionCdpSender,
  params: Record<string, unknown>,
  sessionId: string
): Promise<unknown> {
  const { type, x, y } = params
  const captured = capturingRoute(webContents, params)
  const held = captured?.sessions.at(-1) === sessionId ? captured : null
  if (type !== 'mousePressed' && !held) {
    return await sendCommand('Input.dispatchMouseEvent', params, sessionId)
  }
  const send = endWithFrameSession(webContents, sendCommand)
  // Drag steps await the frame, and remote admission can end meanwhile.
  const sendInput: GuestSessionCdpSender = (method, inputParams, inputSessionId) => {
    assertRemoteCliPageAccess(webContents.id)
    return send(method, inputParams, inputSessionId)
  }
  const deliver = (): Promise<unknown> => sendInput('Input.dispatchMouseEvent', params, sessionId)
  if (held) {
    const { pressedFrameId: frameId } = held
    return await sendCapturingInput(webContents, held, held, params, async () => {
      // A press goes out in this task, before anything that waits on the page.
      if (type === 'mousePressed' || !frameId || typeof x !== 'number' || typeof y !== 'number') {
        return await deliver()
      }
      const at = { frameId, sessionId, x, y }
      const senders = { send, sendInput }
      const isDrag = await sendFrameDragInput(webContents, senders, at, params, async () => at)
      return isDrag ? {} : await deliver()
    })
  }
  const frameId = frameIdOfSession(webContents, sessionId)
  if (!frameId) {
    return await deliver()
  }
  if (!captured) {
    forgetFrameDrag(webContents)
  }
  const route = { frameIds: [frameId], sessions: [sessionId], frames: [OFF_FRAME], pageScale: 1 }
  return await sendCapturingInput(webContents, route, null, params, deliver)
}
