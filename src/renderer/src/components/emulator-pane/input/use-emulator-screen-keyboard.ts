import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject
} from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { syncSimulatorKeyboardLayout, typeEmulatorText } from './emulator-keyboard-runtime'
import { isMacUserAgent } from '@/app-shell/platform/user-agent-platform'
import type { ServeSimKeyboardFrame } from '../../../../../shared/emulator/emulator-keyboard-frame'
import type { EmulatorKeyboardCapture } from './emulator-keyboard-submenu'
import { sendAndroidKey } from './android-keyboard-input'
import {
  KEYBOARD_FRAME_DELAY_MS,
  type ScrcpyKeyboard
} from '../streaming/use-emulator-control-stream'
import { pasteTextIntoEmulator, type EmulatorKeyboardPasteResult } from './emulator-keyboard-paste'
import {
  HeldSimulatorInput,
  simulatorKeyFrames,
  type HeldSimulatorInputSinks,
  type SimulatorKeyPress
} from './simulator-keyboard-input'
import { useEmulatorKeyboardProxy } from './use-emulator-keyboard-proxy'

type UseEmulatorScreenKeyboardArgs = {
  cancelKeyboardFrames: () => void
  canInteract: boolean
  /** Lets the toolbar's menu read the capture and give it back. */
  captureRef: RefObject<EmulatorKeyboardCapture | null>
  /** The device the pane shows. */
  deviceId: string | undefined
  /** Set for Android panes, which have no serve-sim socket for HID frames. */
  scrcpyKeyboard: ScrcpyKeyboard | null
  sendKeyboardFrames: (frames: ServeSimKeyboardFrame[]) => boolean
  worktreeId: string
}

export function useEmulatorScreenKeyboard({
  cancelKeyboardFrames,
  canInteract,
  captureRef,
  deviceId,
  scrcpyKeyboard,
  sendKeyboardFrames,
  worktreeId
}: UseEmulatorScreenKeyboardArgs) {
  const captureActiveRef = useRef(false)
  const pasteRequestIdRef = useRef(0)
  // True once main has put the simulator's hardware layout on the Mac's, so physical keys type what the Mac key shows.
  const physicalKeysRef = useRef(false)
  const printableAsTextRef = useRef(false)
  const layoutSyncIdRef = useRef(0)
  const [keyboardCaptureActive, setKeyboardCaptureActive] = useState(false)

  // Keys wait during a layout sync (so none goes under the old layout) and behind committed IME text.
  const [heldInput] = useState(() => new HeldSimulatorInput())
  const simulatorSinks = useMemo<HeldSimulatorInputSinks>(
    () => ({
      keyFrames: (press) =>
        simulatorKeyFrames(press, physicalKeysRef.current, printableAsTextRef.current),
      sendFrames: (frames) =>
        captureActiveRef.current && sendKeyboardFrames(frames)
          ? (frames.length - 1) * KEYBOARD_FRAME_DELAY_MS
          : null,
      typeText: (text) => typeEmulatorText(worktreeId, deviceId, text)
    }),
    [deviceId, sendKeyboardFrames, worktreeId]
  )
  const { physicalDeadKeyRef, keyboardProxyRef, ...keyboardProxyHandlers } =
    useEmulatorKeyboardProxy({
      canInteract,
      captureActiveRef,
      heldInput,
      scrcpyKeyboard,
      simulatorSinks
    })

  const syncKeyboardLayout = useCallback((): void => {
    if (scrcpyKeyboard) {
      return
    }
    const syncId = ++layoutSyncIdRef.current
    heldInput.startSync()
    // A dead key the simulator took under the old layout no longer owns the Mac's next composition.
    physicalDeadKeyRef.current = false
    void syncSimulatorKeyboardLayout(worktreeId)
      .catch(() => ({ physicalKeys: false, printableAsText: false }))
      .then((layout) => {
        if (syncId !== layoutSyncIdRef.current) {
          return
        }
        physicalKeysRef.current = layout.physicalKeys
        printableAsTextRef.current = layout.printableAsText
        heldInput.finishSync(simulatorSinks)
      })
  }, [heldInput, physicalDeadKeyRef, scrcpyKeyboard, simulatorSinks, worktreeId])

  const setCaptureActive = useCallback(
    (active: boolean): void => {
      if (!active) {
        pasteRequestIdRef.current += 1
        cancelKeyboardFrames()
        // Keys buffered for this capture must not be delivered into a later one.
        layoutSyncIdRef.current += 1
        heldInput.clear()
        physicalDeadKeyRef.current = false
      } else if (!captureActiveRef.current) {
        syncKeyboardLayout()
      }
      captureActiveRef.current = active
      setKeyboardCaptureActive(active)
    },
    [cancelKeyboardFrames, heldInput, physicalDeadKeyRef, syncKeyboardLayout]
  )

  // A Mac input source switch while typing into the simulator moves its layout too.
  useEffect(
    () =>
      window.api.app.onKeyboardLayoutChanged((event) => {
        if (event.phase === 'invalidated' && captureActiveRef.current) {
          syncKeyboardLayout()
        }
      }),
    [syncKeyboardLayout]
  )

  useEffect(() => {
    if (!canInteract) {
      setCaptureActive(false)
    }
  }, [canInteract, setCaptureActive])

  // `syncKeyboardLayout` changes with the device: input held for the old one is dropped, and capture syncs the new one.
  useEffect(() => {
    if (captureActiveRef.current) {
      syncKeyboardLayout()
    }
    return () => {
      layoutSyncIdRef.current += 1
      pasteRequestIdRef.current += 1
      heldInput.clear()
    }
  }, [heldInput, syncKeyboardLayout])

  const enableKeyboardCapture = useCallback(() => {
    if (canInteract) {
      try {
        keyboardProxyRef.current?.focus({ preventScroll: true })
      } catch {}
      setCaptureActive(true)
    }
  }, [canInteract, keyboardProxyRef, setCaptureActive])

  useImperativeHandle(
    captureRef,
    () => ({ active: keyboardCaptureActive, start: enableKeyboardCapture }),
    [enableKeyboardCapture, keyboardCaptureActive]
  )

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLElement>) => {
      // Focus moving between the screen and its keyboard proxy stays in the pane.
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      ) {
        return
      }
      setCaptureActive(false)
    },
    [setCaptureActive]
  )

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const simulatorOption = !scrcpyKeyboard && (physicalKeysRef.current || heldInput.holding)
      // A key the host input method is composing with is the IME's; its text arrives on commit.
      const imeKey = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229
      // Only a simulator known to follow the Mac layout composes dead keys from physical keys.
      const simulatorDeadKey =
        !scrcpyKeyboard &&
        physicalKeysRef.current &&
        !heldInput.syncingLayout &&
        (event.key === 'Dead' || (imeKey && physicalDeadKeyRef.current))
      if (event.key === 'Dead' && !simulatorDeadKey) {
        // The Mac composes this dead key, so its composition must reach the device.
        physicalDeadKeyRef.current = false
      }
      // Android takes whatever character the host layout produced as text, Option and AltGr ones too.
      const androidText = scrcpyKeyboard !== null && [...event.key].length === 1
      // AltGr arrives as Ctrl+Alt on Windows and Linux; its characters are text, not a Ctrl shortcut.
      const altGraphText = androidText && event.getModifierState('AltGraph')
      // Only Mac Option composes a character; plain Alt+letter elsewhere stays a shortcut.
      const optionText = androidText && isMacUserAgent()
      if (
        !canInteract ||
        ((imeKey || event.key === 'Dead') && !simulatorDeadKey) ||
        event.metaKey ||
        (event.ctrlKey && !altGraphText) ||
        (event.altKey && !simulatorOption && !optionText && !altGraphText)
      ) {
        return
      }

      if (event.key === 'Escape') {
        if (captureActiveRef.current) {
          setCaptureActive(false)
          keyboardProxyRef.current?.blur()
          event.currentTarget.blur()
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }

      if (!captureActiveRef.current) {
        if (event.key === 'Enter' || event.key === ' ') {
          setCaptureActive(true)
          event.preventDefault()
          event.stopPropagation()
        }
        return
      }

      if (!scrcpyKeyboard) {
        const press: SimulatorKeyPress = {
          alt: event.altKey,
          capsLetter:
            event.getModifierState('CapsLock') &&
            [...event.key].length === 1 &&
            event.key !== event.key.toLowerCase(),
          code: event.code,
          key: event.key,
          shift: event.shiftKey
        }
        // A key the simulator can't press is left to the proxy, which commits its text.
        if (heldInput.pressKey(press, simulatorSinks) === 'unsupported') {
          return
        }
        if (event.key === 'Dead' || !imeKey) {
          physicalDeadKeyRef.current = event.key === 'Dead'
        }
        event.preventDefault()
        event.stopPropagation()
        return
      }

      const sent = sendAndroidKey(scrcpyKeyboard, {
        code: event.code,
        key: event.key,
        shift: event.shiftKey,
        typesText: androidText
      })
      if (!sent) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
    },
    [
      canInteract,
      heldInput,
      keyboardProxyRef,
      physicalDeadKeyRef,
      scrcpyKeyboard,
      setCaptureActive,
      simulatorSinks
    ]
  )

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLDivElement>) => {
      if (!canInteract || !captureActiveRef.current) {
        return
      }
      const text = event.clipboardData.getData('text')
      if (!text) {
        return
      }
      event.preventDefault()
      event.stopPropagation()

      if (scrcpyKeyboard) {
        cancelKeyboardFrames()
      }
      const pasteRequestId = ++pasteRequestIdRef.current
      const paste = pasteTextIntoEmulator({
        send: scrcpyKeyboard
          ? scrcpyKeyboard.pasteText
          : (value) =>
              heldInput.pasteText(
                () => typeEmulatorText(worktreeId, deviceId, value, true).then(() => true),
                simulatorSinks
              ),
        text
      })
      void paste.then((result) => {
        if (pasteRequestIdRef.current === pasteRequestId) {
          showEmulatorKeyboardPasteResult(result)
        }
      })
    },
    [
      canInteract,
      cancelKeyboardFrames,
      deviceId,
      heldInput,
      scrcpyKeyboard,
      simulatorSinks,
      worktreeId
    ]
  )

  return {
    enableKeyboardCapture,
    handleBlur,
    handleKeyDown,
    handlePaste,
    keyboardCaptureActive,
    keyboardProxyRef,
    ...keyboardProxyHandlers
  }
}

function showEmulatorKeyboardPasteResult(result: EmulatorKeyboardPasteResult): void {
  if (result.status !== 'rejected' || result.reason === 'empty') {
    return
  }

  if (result.reason === 'too-large') {
    toast.error(
      translate(
        'auto.components.emulator.pane.useEmulatorScreenKeyboard.pasteTooLarge',
        'Paste is too large for emulator keyboard input.'
      )
    )
    return
  }

  toast.error(
    translate(
      'auto.components.emulator.pane.useEmulatorScreenKeyboard.pasteTargetUnavailable',
      'Emulator keyboard paste failed because the device is not ready.'
    )
  )
}
