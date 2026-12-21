import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import type { DictationState } from '../../../../../../shared/speech/speech-types'
import {
  DICTATION_CONTROL_EVENT,
  dispatchDictationControl
} from '../../../dictation/dictation-control-events'

function isActiveRecordingState(state: DictationState): boolean {
  return state === 'starting' || state === 'listening'
}

export function useNativeChatDictation(
  textareaRef: RefObject<{ focus: () => void } | null>,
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
  const holdActiveRef = useRef(false)
  const dictationState = useAppStoreKey('dictationState')
  const voiceSettings = useAppStoreKey('settings', (settings) => settings?.voice)
  const isDictating =
    dictationPressed ||
    dictationState === 'starting' ||
    dictationState === 'listening' ||
    dictationState === 'stopping'
  const dictationDisabled = !isDictating && (disabled || voiceSettings?.enabled !== true)
  const focusForDictation = useCallback(() => textareaRef.current?.focus(), [textareaRef])
  const disarmHold = useCallback(() => {
    holdActiveRef.current = false
    setDictationPressed(false)
  }, [])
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
    holdActiveRef.current = true
    setDictationPressed(true)
    focusForDictation()
    dispatchDictationControl('start')
  }, [disabled, dictationDisabled, focusForDictation, isDictating])
  const stopHoldDictation = useCallback(() => {
    if (!holdActiveRef.current) {
      return
    }
    disarmHold()
    dispatchDictationControl('stop')
  }, [disarmHold])
  // Inline dictation unmounts the mic button mid-hold, so catch pointer release at the window,
  // and disarm immediately if the gesture's recording ends or is cancelled so a stale release
  // cannot stop a later recording.
  useEffect(() => {
    if (!dictationPressed) {
      return
    }
    let seenActive = isActiveRecordingState(useAppStore.getState().dictationState)
    const unsubscribeStore = subscribeAppStoreKeys(['dictationState'], () => {
      if (isActiveRecordingState(useAppStore.getState().dictationState)) {
        seenActive = true
      } else if (seenActive) {
        disarmHold()
      }
    })
    const handleControl = (event: Event): void => {
      if (
        event instanceof CustomEvent &&
        (event.detail === 'cancel' ||
          event.detail === 'stop' ||
          event.detail === 'start' ||
          event.detail === 'toggle')
      ) {
        disarmHold()
      }
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key === 'Escape' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        disarmHold()
      }
    }
    const release = (): void => {
      if (!holdActiveRef.current) {
        return
      }
      disarmHold()
      dispatchDictationControl('stop')
    }
    document.addEventListener(DICTATION_CONTROL_EVENT, handleControl)
    addAppKeyListener('keydown', handleKeyDown, { first: true })
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    window.addEventListener('blur', release)
    return () => {
      unsubscribeStore()
      document.removeEventListener(DICTATION_CONTROL_EVENT, handleControl)
      removeAppKeyListener('keydown', handleKeyDown)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      window.removeEventListener('blur', release)
    }
  }, [dictationPressed, disarmHold])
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
