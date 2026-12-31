import { useCallback, useRef } from 'react'
import {
  encodeServeSimDigitalCrownFrame,
  encodeServeSimHardwareButtonFrame,
  type ServeSimHardwareButtonFrame
} from '#shared/emulator/emulator-hardware-frame'

/** Simulator hardware buttons and crown over the serve-sim socket; Android has none, so `available` is false. */
export function useServeSimHardwareInput(
  getOpenSocket: () => WebSocket | null,
  available: boolean
) {
  const heldButtonsRef = useRef<Map<string, ServeSimHardwareButtonFrame>>(new Map())

  const send = useCallback(
    (frame: Uint8Array<ArrayBuffer>): boolean => {
      const ws = available ? getOpenSocket() : null
      if (!ws) {
        return false
      }
      try {
        ws.send(frame)
        return true
      } catch {
        return false
      }
    },
    [available, getOpenSocket]
  )

  const sendHardwareButton = useCallback(
    (button: ServeSimHardwareButtonFrame): boolean => {
      if (!send(encodeServeSimHardwareButtonFrame(button))) {
        return false
      }
      if (button.phase === 'down') {
        heldButtonsRef.current.set(button.button, button)
      } else {
        heldButtonsRef.current.delete(button.button)
      }
      return true
    },
    [send]
  )

  const sendDigitalCrown = useCallback(
    (delta: number): boolean => send(encodeServeSimDigitalCrownFrame(delta)),
    [send]
  )

  /** A button held when the socket goes away would stay pressed in the guest, so release it first. */
  const releaseHeldButtons = useCallback((): void => {
    for (const button of heldButtonsRef.current.values()) {
      send(encodeServeSimHardwareButtonFrame({ ...button, phase: 'up' }))
    }
    heldButtonsRef.current.clear()
  }, [send])

  /** A closed socket leaves nothing to send the release on. */
  const forgetHeldButtons = useCallback((): void => heldButtonsRef.current.clear(), [])

  return { sendHardwareButton, sendDigitalCrown, releaseHeldButtons, forgetHeldButtons }
}
