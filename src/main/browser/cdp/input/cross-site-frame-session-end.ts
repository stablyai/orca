import type { WebContents } from 'electron'
import type { GuestSessionCdpSender } from './guest-frame-input-sessions'

export class FrameSessionEndedError extends Error {}

/** Chromium never answers commands left on a frame's session once the frame is removed; end them here. */
export function endWithFrameSession(
  webContents: WebContents,
  send: GuestSessionCdpSender
): GuestSessionCdpSender {
  // The getter throws once the guest is destroyed, which can happen while a command waits.
  const guestDebugger = webContents.debugger
  return async (method, params, sessionId) => {
    if (!sessionId) {
      return await send(method, params)
    }
    const { promise: ended, resolve, reject } = Promise.withResolvers<unknown>()
    const onMessage = (_event: unknown, name: string, detail: Record<string, unknown>): void => {
      if (name !== 'Target.detachedFromTarget' || detail.sessionId !== sessionId) {
        return
      }
      // A command sent to the session from inside its own detach event crashes Chromium; resume after it.
      setImmediate(() => {
        if (method.startsWith('Input.')) {
          // The input went with its frame, often because it closed it; sending it again would click the page.
          resolve({})
        } else {
          reject(new FrameSessionEndedError('The embedded frame was removed.'))
        }
      })
    }
    guestDebugger.on('message', onMessage)
    try {
      return await Promise.race([send(method, params, sessionId), ended])
    } finally {
      guestDebugger.removeListener('message', onMessage)
    }
  }
}
