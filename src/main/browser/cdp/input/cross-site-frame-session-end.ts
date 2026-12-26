import type { WebContents } from 'electron'
import type { GuestSessionCdpSender } from './guest-frame-input-sessions'

export class FrameSessionEndedError extends Error {}

export function isFrameSessionGone(error: unknown): boolean {
  return (
    error instanceof FrameSessionEndedError ||
    // Chromium's reply when a frame navigated away or the debugger reattached since the session opened.
    (error instanceof Error && /session with given id not found/i.test(error.message))
  )
}

// Chromium's browser process answers this without waiting on the frame, after first reporting a crash.
const CRASH_QUERY = 'Inspector.enable'

/** Chromium never answers commands left on a frame's session once the frame is removed or crashes; end them here. */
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
    let hasEnded = false
    const onMessage = (
      _event: unknown,
      name: string,
      detail: Record<string, unknown>,
      eventSessionId?: string
    ): void => {
      const endedSessionId =
        name === 'Target.detachedFromTarget'
          ? detail.sessionId
          : name === 'Inspector.targetCrashed'
            ? eventSessionId
            : undefined
      if (endedSessionId !== sessionId) {
        return
      }
      hasEnded = true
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
    if (method !== CRASH_QUERY) {
      // A frame that crashed earlier would hold the command too; this has its crash reported again.
      void send(CRASH_QUERY, {}, sessionId).catch(() => {})
    }
    try {
      const answer = await Promise.race([send(method, params, sessionId), ended])
      return hasEnded ? await ended : answer
    } finally {
      guestDebugger.removeListener('message', onMessage)
    }
  }
}

/** Rejects when the frame was removed or crashed. `send` must end with the frame's session. */
export async function assertFrameSessionLive(
  send: GuestSessionCdpSender,
  sessionId: string
): Promise<void> {
  await send(CRASH_QUERY, {}, sessionId)
}

/** Chromium keeps listing a crashed frame until it reloads. */
export async function hasFrameCrashed(
  send: GuestSessionCdpSender,
  sessionId: string
): Promise<boolean> {
  try {
    await assertFrameSessionLive(send, sessionId)
    return false
  } catch (error) {
    return error instanceof FrameSessionEndedError
  }
}
