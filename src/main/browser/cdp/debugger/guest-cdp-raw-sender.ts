import type { WebContents } from 'electron'
import { trackRemoteCliInput } from '../../routing/input-ownership/remote-cli-page-admission'
import { prepareGuestCdpInput, scaleGuestCdpInput } from './guest-cdp-input-scale'
import { trackDebuggerSetting } from './guest-cdp-metrics'
import { frameIdOfSession } from '../input/guest-frame-input-sessions'

export type GuestCdpCommandOptions = {
  onMetricsApplied?: (epoch: number) => void
  fromDebugger?: boolean
}

/** The scaled and tracked send of one command, and of the commands that routing its input adds. */
export function rawGuestSender(
  guest: WebContents,
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string,
  options?: GuestCdpCommandOptions
): (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown> {
  const sendRaw = async (
    rawMethod: string,
    rawParams?: Record<string, unknown>,
    rawSessionId?: string
  ): Promise<unknown> => {
    const intent = rawMethod === method && rawParams?.type === params?.type ? params : rawParams
    const ready = prepareGuestCdpInput(
      guest,
      rawMethod,
      rawParams?.type === 'mouseReleased' ? intent : rawParams,
      sessionId
    )
    const scaled = scaleGuestCdpInput(guest, rawMethod, rawParams, rawSessionId)
    const result = trackRemoteCliInput(
      guest.id,
      rawMethod,
      intent,
      () => guest.debugger.sendCommand(rawMethod, scaled, rawSessionId),
      rawSessionId && frameIdOfSession(guest, rawSessionId)
    )
    if (
      rawMethod === 'Input.dispatchMouseEvent' &&
      intent === params &&
      params?.button !== 'none' &&
      scaled?.type === 'mouseReleased' &&
      ready?.button === 'none' &&
      !scaled.buttons
    ) {
      void sendRaw(
        rawMethod,
        { type: 'mouseMoved', x: -1, y: -1, button: 'none', buttons: 0 },
        rawSessionId
      ).catch(() => {})
    }
    // Revocation can reject the caller after Chromium has confirmed the debugger write.
    return options?.fromDebugger && rawSessionId === undefined
      ? trackDebuggerSetting(guest, rawMethod, result)
      : result
  }
  return sendRaw
}
