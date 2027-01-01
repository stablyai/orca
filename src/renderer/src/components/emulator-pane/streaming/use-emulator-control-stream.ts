import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import {
  encodeServeSimKeyboardFrame,
  type ServeSimKeyboardFrame
} from '../../../../../shared/emulator/emulator-keyboard-frame'
import {
  encodeServeSimTouchFrame,
  type ServeSimTouchFrame
} from '../../../../../shared/emulator/emulator-touch-frame'
import {
  encodeServeSimDigitalCrownFrame,
  encodeServeSimHardwareButtonFrame,
  type ServeSimHardwareButtonFrame
} from '#shared/emulator/emulator-hardware-frame'
import { RotateOrientation } from '../../../../../shared/rpc-contract/emulator/emulator-params'
import type { EmulatorStreamOrientation } from '../frame/emulator-device-frame-layout'

const RECONNECT_DELAY_MS = 750
export const KEYBOARD_FRAME_DELAY_MS = 4
const SERVE_SIM_CONFIG_MESSAGE_TAG = 130

// serve-sim pushes {width, height, orientation} on connect and on every rotate, fold or resize.
function decodeServeSimOrientation(data: unknown): EmulatorStreamOrientation | undefined {
  if (!(data instanceof ArrayBuffer)) {
    return undefined
  }
  const bytes = new Uint8Array(data)
  if (bytes[0] !== SERVE_SIM_CONFIG_MESSAGE_TAG) {
    return undefined
  }
  try {
    const config: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(1)))
    const orientation =
      typeof config === 'object' && config !== null && 'orientation' in config
        ? RotateOrientation.safeParse(config.orientation)
        : undefined
    return orientation?.success ? orientation.data : undefined
  } catch {
    return undefined
  }
}

// Android keycode names (see android-input-mapping.ts) for the named keys; others type as text.
export const ANDROID_KEY_BUTTONS: Readonly<Record<string, string>> = {
  Enter: 'enter',
  Tab: 'tab',
  Backspace: 'backspace',
  Delete: 'forward_delete',
  ArrowUp: 'dpad_up',
  ArrowDown: 'dpad_down',
  ArrowLeft: 'dpad_left',
  ArrowRight: 'dpad_right',
  Home: 'move_home',
  End: 'move_end',
  PageUp: 'page_up',
  PageDown: 'page_down'
}

export type ScrcpyKeyboard = {
  sendKey: (name: string, shift: boolean) => void
  /** A key on the device's hardware keyboard; devices without one type `text` or press `button`. */
  sendHidKey: (key: { usage: number; shift: boolean; text?: string; button?: string }) => void
  sendText: (text: string) => Promise<boolean>
  /** One clipboard paste on the device, newlines kept as text. */
  pasteText: (text: string) => Promise<boolean>
}

export type EmulatorControlStream = {
  cancelKeyboardFrames: () => void
  connected: boolean
  /** Android keys and text for main's scrcpy control socket; null for serve-sim sessions. */
  scrcpyKeyboard: ScrcpyKeyboard | null
  reportedOrientation: EmulatorStreamOrientation | null
  sendKeyboardFrames: (frames: ServeSimKeyboardFrame[]) => boolean
  sendTouch: (touch: ServeSimTouchFrame) => boolean
  /** Simulator hardware buttons by HID usage; false on Android, which has no serve-sim socket. */
  sendHardwareButton: (button: ServeSimHardwareButtonFrame) => boolean
  sendDigitalCrown: (delta: number) => boolean
}

/** `owner: null` means the pane that pressed it closed before the release could be sent. */
type HeldHardwareButton = { owner: object | null; frame: ServeSimHardwareButtonFrame }

// Keyed by socket URL so a release reaches only the device that got the press; module scope outlives a pane reopen.
const heldButtonsByUrl = new Map<string, Set<HeldHardwareButton>>()

/** Simulator hardware buttons and crown over the serve-sim socket; Android has none, so `available` is false. */
function useServeSimHardwareInput(
  getOpenSocket: () => WebSocket | null,
  wsUrl: string | undefined,
  available: boolean
) {
  // Panes showing one device share its URL; each releases only its own presses and orphaned ones.
  const [owner] = useState(() => ({}))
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
      if (wsUrl) {
        const held = heldButtonsByUrl.get(wsUrl) ?? new Set()
        for (const entry of held) {
          if (entry.owner === owner && entry.frame.button === button.button) {
            held.delete(entry)
          }
        }
        if (button.phase === 'down') {
          held.add({ owner, frame: button })
        }
        if (held.size > 0) {
          heldButtonsByUrl.set(wsUrl, held)
        } else {
          heldButtonsByUrl.delete(wsUrl)
        }
      }
      return true
    },
    [owner, send, wsUrl]
  )

  const sendDigitalCrown = useCallback(
    (delta: number): boolean => send(encodeServeSimDigitalCrownFrame(delta)),
    [send]
  )

  /** serve-sim keeps a button pressed when its socket drops, so a release waits until one can be sent.
   *  `disown` hands presses still unsent to the next pane on this URL. */
  const releaseHeldButtons = useCallback(
    (disown = false): void => {
      const held = wsUrl ? heldButtonsByUrl.get(wsUrl) : undefined
      if (!held || !wsUrl) {
        return
      }
      for (const entry of held) {
        if (entry.owner !== owner && entry.owner !== null) {
          continue
        }
        if (send(encodeServeSimHardwareButtonFrame({ ...entry.frame, phase: 'up' }))) {
          held.delete(entry)
        } else if (disown) {
          entry.owner = null
        }
      }
      if (held.size === 0) {
        heldButtonsByUrl.delete(wsUrl)
      }
    },
    [owner, send, wsUrl]
  )

  return { sendHardwareButton, sendDigitalCrown, releaseHeldButtons }
}

// Android has no serve-sim socket: its touches go to main, which owns the scrcpy control socket.
export function useEmulatorControlStream(
  wsUrl: string | undefined,
  enabled: boolean,
  scrcpyDeviceId: string | null,
  reportedOrientationRef: RefObject<EmulatorStreamOrientation | null>
): EmulatorControlStream {
  const wsRef = useRef<WebSocket | null>(null)
  const lastTouchRef = useRef<ServeSimTouchFrame | null>(null)
  const keyboardTimerIdsRef = useRef<Set<number>>(new Set())
  const pressedKeyboardUsagesRef = useRef<Set<number>>(new Set())
  const [connected, setConnected] = useState(false)
  // Keyed by socket URL so a paused socket keeps the last orientation instead of dropping the picture's turn.
  const [reportedConfig, setReportedConfig] = useState<{
    wsUrl: string
    orientation: EmulatorStreamOrientation
  } | null>(null)

  const clearKeyboardTimers = useCallback((): void => {
    for (const timerId of keyboardTimerIdsRef.current) {
      window.clearTimeout(timerId)
    }
    keyboardTimerIdsRef.current.clear()
  }, [])

  const getOpenSocket = useCallback((): WebSocket | null => {
    const ws = wsRef.current
    return ws?.readyState === WebSocket.OPEN ? ws : null
  }, [])
  const { sendHardwareButton, sendDigitalCrown, releaseHeldButtons } = useServeSimHardwareInput(
    getOpenSocket,
    wsUrl,
    !scrcpyDeviceId
  )

  const sendKeyboardFrameNow = useCallback(
    (frame: ServeSimKeyboardFrame): boolean => {
      const ws = getOpenSocket()
      if (!ws) {
        return false
      }
      try {
        ws.send(encodeServeSimKeyboardFrame(frame))
        if (frame.type === 'down') {
          pressedKeyboardUsagesRef.current.add(frame.usage)
        } else {
          pressedKeyboardUsagesRef.current.delete(frame.usage)
        }
        return true
      } catch {
        return false
      }
    },
    [getOpenSocket]
  )

  const releasePressedKeyboardUsages = useCallback(
    (resetAfterRelease = false): void => {
      const usages = Array.from(pressedKeyboardUsagesRef.current).toReversed()
      for (const usage of usages) {
        sendKeyboardFrameNow({ type: 'up', usage })
      }
      if (resetAfterRelease) {
        pressedKeyboardUsagesRef.current.clear()
      }
    },
    [sendKeyboardFrameNow]
  )

  const cancelKeyboardFrames = useCallback((): void => {
    clearKeyboardTimers()
    releasePressedKeyboardUsages(true)
  }, [clearKeyboardTimers, releasePressedKeyboardUsages])

  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup closes the socket held in wsRef and stops reconnects.
  useEffect(() => {
    if (!enabled || !wsUrl) {
      setConnected(false)
      return
    }

    let disposed = false
    let reconnectTimerId: number | null = null

    const clearReconnectTimer = (): void => {
      if (reconnectTimerId !== null) {
        window.clearTimeout(reconnectTimerId)
        reconnectTimerId = null
      }
    }

    const connect = (): void => {
      clearReconnectTimer()
      const ws = new WebSocket(wsUrl)
      ws.binaryType = 'arraybuffer'
      wsRef.current = ws

      ws.onopen = () => {
        if (!disposed && wsRef.current === ws) {
          releasePressedKeyboardUsages()
          releaseHeldButtons()
          setConnected(true)
        }
      }

      ws.onmessage = (event) => {
        const orientation = decodeServeSimOrientation(event.data)
        if (orientation && !disposed && wsRef.current === ws) {
          setReportedConfig({ wsUrl, orientation })
        }
      }

      ws.onerror = () => {
        ws.close()
      }

      ws.onclose = () => {
        // A replaced socket can close after its successor opens; it must not reset the live one.
        if (wsRef.current !== ws) {
          return
        }
        wsRef.current = null
        lastTouchRef.current = null
        clearKeyboardTimers()
        setConnected(false)
        if (!disposed) {
          reconnectTimerId = window.setTimeout(connect, RECONNECT_DELAY_MS)
        }
      }
    }

    connect()

    return () => {
      disposed = true
      clearReconnectTimer()
      // Interrupted HID input can stay pressed after disconnect, so release keys and touches first.
      cancelKeyboardFrames()
      const ws = wsRef.current
      const touch = lastTouchRef.current
      if (ws?.readyState === WebSocket.OPEN && touch) {
        try {
          ws.send(encodeServeSimTouchFrame({ ...touch, type: 'end' }))
        } catch {}
      }
      lastTouchRef.current = null
      releaseHeldButtons(true)
      if (ws) {
        wsRef.current = null
        ws.close()
      }
      setConnected(false)
    }
  }, [
    cancelKeyboardFrames,
    clearKeyboardTimers,
    enabled,
    releaseHeldButtons,
    releasePressedKeyboardUsages,
    wsUrl
  ])

  const sendTouch = useCallback(
    (touch: ServeSimTouchFrame): boolean => {
      // The frame only begins touches while it can interact; later phases must still release.
      if (scrcpyDeviceId) {
        window.api.emulator.sendScrcpyTouch({
          deviceId: scrcpyDeviceId,
          type: touch.type,
          x: touch.x,
          y: touch.y
        })
        return true
      }
      const ws = getOpenSocket()
      if (!ws) {
        return false
      }
      try {
        ws.send(encodeServeSimTouchFrame(touch))
        lastTouchRef.current = touch.type === 'end' ? null : touch
        return true
      } catch {
        return false
      }
    },
    [getOpenSocket, scrcpyDeviceId]
  )

  const sendKeyboardFrames = useCallback(
    (frames: ServeSimKeyboardFrame[]): boolean => {
      if (frames.length === 0 || !getOpenSocket()) {
        return false
      }

      for (const [index, frame] of frames.entries()) {
        if (index === 0) {
          if (!sendKeyboardFrameNow(frame)) {
            return false
          }
          continue
        }
        // Space HID frames because CoreSimulator can drop down/up/shift events sent in the same tick.
        const timerId = window.setTimeout(() => {
          keyboardTimerIdsRef.current.delete(timerId)
          sendKeyboardFrameNow(frame)
        }, index * KEYBOARD_FRAME_DELAY_MS)
        keyboardTimerIdsRef.current.add(timerId)
      }
      return true
    },
    [getOpenSocket, sendKeyboardFrameNow]
  )

  const scrcpyKeyboard = useMemo<ScrcpyKeyboard | null>(
    () =>
      scrcpyDeviceId
        ? {
            sendKey: (key, shift) =>
              void window.api.emulator
                .sendScrcpyKeyboard({ deviceId: scrcpyDeviceId, key, shift })
                .catch(() => false),
            sendHidKey: ({ usage, shift, text, button }) => {
              const hid = { usage, shift }
              void window.api.emulator
                .sendScrcpyKeyboard(
                  button === undefined
                    ? { deviceId: scrcpyDeviceId, hid, text: text ?? '' }
                    : { deviceId: scrcpyDeviceId, hid, key: button, shift }
                )
                .catch(() => false)
            },
            sendText: (text) =>
              window.api.emulator
                .sendScrcpyKeyboard({ deviceId: scrcpyDeviceId, text })
                .catch(() => false),
            pasteText: (text) =>
              window.api.emulator
                .sendScrcpyKeyboard({ deviceId: scrcpyDeviceId, text, paste: true })
                .catch(() => false)
          }
        : null,
    [scrcpyDeviceId]
  )

  const reportedOrientation =
    reportedConfig && reportedConfig.wsUrl === wsUrl ? reportedConfig.orientation : null
  useImperativeHandle<EmulatorStreamOrientation | null, EmulatorStreamOrientation | null>(
    reportedOrientationRef,
    () => reportedOrientation,
    [reportedOrientation]
  )
  return {
    cancelKeyboardFrames,
    connected,
    reportedOrientation,
    scrcpyKeyboard,
    sendDigitalCrown,
    sendHardwareButton,
    sendKeyboardFrames,
    sendTouch
  }
}
