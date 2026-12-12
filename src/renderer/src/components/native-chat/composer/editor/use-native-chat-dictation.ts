import type { NativeChatComposerInput } from './native-chat-composer-input'
import { useCallback, useState, type RefObject } from 'react'
import { useAppStore } from '../../../../store/index'
import { dispatchDictationControl } from '../../../dictation/dictation-control-events'
import { isLiveDictationComposerTarget } from '../../../dictation/dictation-insertion-target'

export function useNativeChatDictation(
  textareaRef: RefObject<NativeChatComposerInput | null>,
  disabled: boolean,
  root?: RefObject<HTMLElement | null>,
  draftScopeKey?: string
): {
  dictationDisabled: boolean
  isDictating: boolean
  /** The live run dictates into this composer, so its transcript lands here and Send can queue it. */
  isDictatingComposer: boolean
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
  const composer = root?.current ?? null
  const isDictatingComposer =
    isDictating &&
    isLiveDictationComposerTarget(composer) &&
    (draftScopeKey === undefined ||
      draftScopeKey === (composer?.dataset.nativeChatComposerScope ?? null))
  const dictationDisabled = !isDictating && (disabled || voiceSettings?.enabled !== true)
  const focusForDictation = useCallback(() => textareaRef.current?.focus(), [textareaRef])
  const toggleDictation = useCallback(() => {
    if (isDictating) {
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
    isDictatingComposer,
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
