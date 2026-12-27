import type React from 'react'
import {
  keybindingContinuationFromInput,
  keybindingFromInputForAction
} from '#shared/keybindings/input'
import { keybindingValidationFailure } from '#shared/keybindings/keybinding-diagnostic-copy'
import { MAX_KEYBINDING_SEQUENCE_LENGTH } from '#shared/keybindings/normalization'
import {
  type ModifierDoubleTapDetector,
  modifierFromKeyEvent,
  toModifierDoubleTapEvent
} from '#shared/keybindings/modifier-double-tap-detector'
import type { KeybindingActionId, KeybindingInput } from '#shared/keybindings/types'
import { keybindingValidationErrorText } from './keybinding-diagnostic-text'

export type ShortcutRecorderKeyDownEvent = {
  key: string
  code: string
  keyCode: number
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat: boolean
  nativeEvent: { isComposing: boolean }
  preventDefault: () => void
  stopPropagation: () => void
}

export function processShortcutRecorderKeyDown(args: {
  event: ShortcutRecorderKeyDownEvent
  actionId: KeybindingActionId
  platform: NodeJS.Platform
  supportsSequenceRecording: boolean
  recordedChords: readonly string[]
  doubleTapDetector: ModifierDoubleTapDetector | null
  setRecordedChords: React.Dispatch<React.SetStateAction<string[]>>
  onCancelRecording: () => void
  onCapture: (actionId: KeybindingActionId, input: KeybindingInput) => void
  onReportError?: (actionId: KeybindingActionId, message: string) => void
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
    onCancelRecording,
    onCapture,
    onReportError,
    onClearError
  } = args

  // Let Tab / Shift+Tab reach the draft Undo/Save buttons once a chord is recorded;
  // Enter and Backspace stay available as sequence continuations.
  if (
    supportsSequenceRecording &&
    recordedChords.length > 0 &&
    event.key === 'Tab' &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  ) {
    doubleTapDetector?.reset()
    return
  }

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

  // Ignore auto-repeat so holding a key never appends unintended repeated chords to a sequence.
  if (event.repeat) {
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
    onReportError?.(
      actionId,
      keybindingValidationErrorText(keybindingValidationFailure('sequenceTooLong'))
    )
    return
  }

  const continuation = keybindingContinuationFromInput(keyInput, platform)
  if (!continuation.ok) {
    onReportError?.(actionId, keybindingValidationErrorText(continuation))
    return
  }
  onClearError(actionId)
  setRecordedChords((prev) => [...prev, continuation.value])
}
