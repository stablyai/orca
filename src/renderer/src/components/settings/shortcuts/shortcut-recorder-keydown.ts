import type React from 'react'
import {
  keybindingContinuationFromInput,
  keybindingFromInputForAction
} from '#shared/keybindings/input'
import { MAX_KEYBINDING_SEQUENCE_LENGTH } from '#shared/keybindings/normalization'
import {
  type ModifierDoubleTapDetector,
  modifierFromKeyEvent,
  toModifierDoubleTapEvent
} from '#shared/keybindings/modifier-double-tap-detector'
import type { KeybindingActionId, KeybindingInput } from '#shared/keybindings/types'

export function processShortcutRecorderKeyDown(args: {
  event: React.KeyboardEvent<HTMLButtonElement>
  actionId: KeybindingActionId
  platform: NodeJS.Platform
  supportsSequenceRecording: boolean
  recordedChords: readonly string[]
  doubleTapDetector: ModifierDoubleTapDetector | null
  setRecordedChords: React.Dispatch<React.SetStateAction<string[]>>
  commitRecordedChords: (chords: readonly string[]) => void
  onCancelRecording: () => void
  onCapture: (actionId: KeybindingActionId, input: KeybindingInput) => void
  onCaptureSequence?: (actionId: KeybindingActionId, binding: string) => void
  onClearError: (actionId: KeybindingActionId) => void
}): void {
  const {
    event,
    actionId,
    platform,
    supportsSequenceRecording,
    recordedChords,
    doubleTapDetector,
    setRecordedChords,
    commitRecordedChords,
    onCancelRecording,
    onCapture,
    onCaptureSequence,
    onClearError
  } = args

  event.preventDefault()
  event.stopPropagation()

  const noModifiers = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey

  if (event.key === 'Escape' && noModifiers) {
    doubleTapDetector?.reset()
    setRecordedChords([])
    onClearError(actionId)
    onCancelRecording()
    return
  }

  if (supportsSequenceRecording && recordedChords.length > 0 && noModifiers) {
    if (event.key === 'Enter') {
      doubleTapDetector?.reset()
      commitRecordedChords(recordedChords)
      return
    }
    if (event.key === 'Backspace') {
      doubleTapDetector?.reset()
      onClearError(actionId)
      setRecordedChords((prev) => prev.slice(0, -1))
      return
    }
  }

  // Modifiers capture only when the detector completes a double-tap as the first step; regular chords wait for their key.
  if (modifierFromKeyEvent(event.code, event.key) !== null) {
    if (recordedChords.length > 0) {
      return
    }
    const detected = doubleTapDetector?.process(
      toModifierDoubleTapEvent({
        type: 'keyDown',
        code: event.code,
        key: event.key,
        shift: event.shiftKey,
        control: event.ctrlKey,
        alt: event.altKey,
        meta: event.metaKey,
        isAutoRepeat: event.repeat
      }),
      Date.now()
    )
    if (detected) {
      onClearError(actionId)
      onCapture(actionId, { doubleTapModifier: detected.modifier })
      doubleTapDetector?.reset()
    }
    return
  }

  doubleTapDetector?.reset()
  const keyInput: KeybindingInput = {
    key: event.key,
    code: event.code,
    isComposing: event.nativeEvent.isComposing,
    keyCode: event.keyCode,
    alt: event.altKey,
    meta: event.metaKey,
    control: event.ctrlKey,
    shift: event.shiftKey
  }

  if (!supportsSequenceRecording) {
    onClearError(actionId)
    onCapture(actionId, keyInput)
    return
  }

  if (recordedChords.length === 0) {
    const captured = keybindingFromInputForAction(actionId, keyInput, platform)
    if (!captured.ok) {
      onCapture(actionId, keyInput)
      return
    }
    onClearError(actionId)
    setRecordedChords([captured.value])
    return
  }

  if (recordedChords.length >= MAX_KEYBINDING_SEQUENCE_LENGTH) {
    commitRecordedChords(recordedChords)
    return
  }

  const continuation = keybindingContinuationFromInput(keyInput, platform)
  if (!continuation.ok) {
    onCaptureSequence?.(actionId, `${recordedChords.join(' ')} ${event.key}`)
    return
  }
  onClearError(actionId)
  setRecordedChords((prev) => [...prev, continuation.value])
}
