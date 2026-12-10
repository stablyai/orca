import { useCallback, useState, type RefObject } from 'react'
import { useAppStore } from '../../../../store/index'
import { dispatchDictationControl } from '../../../dictation/dictation-control-events'

export function useNativeChatDictation(
  textareaRef: RefObject<Pick<HTMLElement, 'focus'> | null>,
  disabled: boolean
): {
  dictationDisabled: boolean
  isDictating: boolean
  isDictationHoldMode: boolean
  toggleDictation: () => void
  startHoldDictation: () => void
  stopHoldDictation: () => void
} {
  const [dictationPressed, setDictationPressed] = useState(false)
  const dictationState = useAppStore((store) => store.dictationState)
  const voiceSettings = useAppStore((store) => store.settings?.voice)
  const isDictating =
    dictationPressed ||
    dictationState === 'starting' ||
    dictationState === 'listening' ||
    dictationState === 'stopping'
  const dictationDisabled = !isDictating && (disabled || voiceSettings?.enabled !== true)
  const focusForDictation = useCallback(() => textareaRef.current?.focus(), [textareaRef])
  const toggleDictation = useCallback(() => {
    if (isDictating) {
      // A focused-field target takes the late transcript only while it still holds focus.
      focusForDictation()
      dispatchDictationControl('stop')
    } else if (!dictationDisabled) {
      focusForDictation()
      dispatchDictationControl('toggle')
    }
  }, [dictationDisabled, focusForDictation, isDictating])
  const startHoldDictation = useCallback(() => {
    if (disabled || dictationDisabled || isDictating) {
      return
    }
    setDictationPressed(true)
    focusForDictation()
    dispatchDictationControl('start')
  }, [disabled, dictationDisabled, focusForDictation, isDictating])
  const stopHoldDictation = useCallback(() => {
    setDictationPressed(false)
    dispatchDictationControl('stop')
  }, [])
  return {
    dictationDisabled,
    isDictating,
    isDictationHoldMode: voiceSettings?.dictationMode === 'hold',
    toggleDictation,
    startHoldDictation,
    stopHoldDictation
  }
}

export function nativeChatDictationFieldProps(
  dictation: ReturnType<typeof useNativeChatDictation>
) {
  return {
    dictationDisabled: dictation.dictationDisabled,
    isDictating: dictation.isDictating,
    isDictationHoldMode: dictation.isDictationHoldMode,
    onDictationToggle: dictation.toggleDictation,
    onDictationHoldStart: dictation.startHoldDictation,
    onDictationHoldEnd: dictation.stopHoldDictation
  }
}
