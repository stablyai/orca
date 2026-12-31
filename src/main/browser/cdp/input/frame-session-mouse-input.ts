import type { WebContents } from 'electron'
import { forgetFrameDrag, sendFrameDragInput } from './cross-site-frame-html-drag'
import { readRecord, readString, type GuestSessionCdpSender } from './guest-frame-input-sessions'
import { capturingRoute, sendCapturingInput } from './pressed-pointer-route'

/**
 * Mouse input that a client sends straight to a cross-site frame's session. Orca delivers a drag
 * that starts there, as it does for page input: Chromium would hand it to the OS, where it hangs on
 * the user's own mouse.
 */
export async function sendFrameSessionMouseInput(
  webContents: WebContents,
  send: GuestSessionCdpSender,
  params: Record<string, unknown>,
  sessionId: string
): Promise<unknown> {
  const deliver = (): Promise<unknown> => send('Input.dispatchMouseEvent', params, sessionId)
  if (params.type === 'mousePressed') {
    const reply = await send('Target.getTargetInfo', {}, sessionId)
    const frameId = readString(readRecord(reply, 'targetInfo'), 'targetId')
    if (!frameId) {
      return await deliver()
    }
    forgetFrameDrag(webContents)
    const route = { frameIds: [frameId], sessions: [sessionId], frames: [], pageScale: 1 }
    return await sendCapturingInput(webContents, route, null, params, deliver)
  }
  const held = capturingRoute(webContents, params)
  const { x, y } = params
  if (
    !held?.pressedFrameId ||
    held.sessions.at(-1) !== sessionId ||
    typeof x !== 'number' ||
    typeof y !== 'number'
  ) {
    return await deliver()
  }
  const at = { frameId: held.pressedFrameId, sessionId, x, y }
  const senders = { send, sendInput: send }
  return await sendCapturingInput(webContents, held, held, params, async () =>
    (await sendFrameDragInput(webContents, senders, at, params, async () => at)) ? {} : deliver()
  )
}
