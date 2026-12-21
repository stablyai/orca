import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import type { DictationState } from '../../../../../../shared/speech/speech-types'
import {
  DICTATION_CONTROL_EVENT,
  dispatchDictationControl
} from '../../../dictation/dictation-control-events'

let nextHoldGestureId = 0

function allocateHoldGestureId(): number {
  nextHoldGestureId += 1
  return nextHoldGestureId
}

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
  startHoldDictation: (pointerId?: number) => void
  stopHoldDictation: (pointerId?: number) => void
} {
  const [dictationPressed, setDictationPressed] = useState(false)
  const holdActiveRef = useRef(false)
  const holdPointerIdRef = useRef<number | null>(null)
  const holdIdRef = useRef<number | null>(null)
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
    holdPointerIdRef.current = null
    holdIdRef.current = null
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
  const startHoldDictation = useCallback(
    (pointerId?: number) => {
      if (disabled || dictationDisabled || isDictating) {
        return
      }
      const holdId = allocateHoldGestureId()
      holdActiveRef.current = true
      holdPointerIdRef.current = pointerId ?? null
      holdIdRef.current = holdId
      setDictationPressed(true)
      focusForDictation()
      dispatchDictationControl('start', holdId)
    },
    [disabled, dictationDisabled, focusForDictation, isDictating]
  )
  const stopHoldDictation = useCallback(
    (pointerId?: number) => {
      if (!holdActiveRef.current) {
        return
      }
      if (
        holdPointerIdRef.current !== null &&
        pointerId !== undefined &&
        pointerId !== holdPointerIdRef.current
      ) {
        return
      }
      const holdId = holdIdRef.current ?? undefined
      disarmHold()
      dispatchDictationControl('stop', holdId)
    },
    [disarmHold]
  )
  // Inline dictation unmounts the mic button mid-hold, so catch the initiating pointer's release
  // at the window and disarm if this gesture's recording ends or is cancelled.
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
        !isImeOwnedKeyboardEvent(event) &&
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
      const holdId = holdIdRef.current ?? undefined
      disarmHold()
      dispatchDictationControl('stop', holdId)
    }
    const releasePointer = (event: PointerEvent): void => {
      if (holdPointerIdRef.current !== null && event.pointerId !== holdPointerIdRef.current) {
        return
      }
      release()
    }
    document.addEventListener(DICTATION_CONTROL_EVENT, handleControl)
    addAppKeyListener('keydown', handleKeyDown, { first: true })
    window.addEventListener('pointerup', releasePointer)
    window.addEventListener('pointercancel', releasePointer)
    window.addEventListener('blur', release)
    return () => {
      unsubscribeStore()
      document.removeEventListener(DICTATION_CONTROL_EVENT, handleControl)
      removeAppKeyListener('keydown', handleKeyDown)
      window.removeEventListener('pointerup', releasePointer)
      window.removeEventListener('pointercancel', releasePointer)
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
