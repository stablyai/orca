import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useFocusEffect } from 'expo-router'
import { Platform } from 'react-native'
import type { MobileTextInputHandle } from '../../../platform/text-input/text-input-handle'

export function useLiveInputImeLearning({
  input,
  scope
}: {
  input: RefObject<MobileTextInputHandle | null>
  scope: string
}) {
  const supported =
    Platform.OS === 'web' &&
    typeof document !== 'undefined' &&
    document.head.querySelector('meta[name="orca-live-input-ime-learning"][content="1"]') !== null
  const [requested, setRequested] = useState(false)
  const composingField = useRef<EventTarget | null>(null)
  const requestedRef = useRef(false)

  const clearRequest = useCallback(() => {
    if (requestedRef.current) {
      requestedRef.current = false
      // End the old editor's connection before removing its attributes on scope exit.
      input.current?.blur()
      setRequested(false)
    }
  }, [input])

  useLayoutEffect(() => clearRequest, [clearRequest, scope])
  useFocusEffect(useCallback(() => clearRequest, [clearRequest]))
  useEffect(() => {
    if (!supported) {
      return
    }
    const onVisibilityChange = () => {
      if (document.hidden) {
        clearRequest()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    const startComposition = (event: Event) => {
      if (event.target === (input.current as unknown)) {
        composingField.current = event.target
      }
    }
    const endComposition = (event: Event) => {
      if (event.target === composingField.current) {
        composingField.current = null
      }
    }
    const syncComposition = (event: Event) => {
      if (event instanceof InputEvent) {
        if (event.isComposing) {
          startComposition(event)
        } else {
          endComposition(event)
        }
      }
    }
    document.addEventListener('compositionstart', startComposition, true)
    document.addEventListener('compositionend', endComposition, true)
    document.addEventListener('blur', endComposition, true)
    document.addEventListener('input', syncComposition, true)
    window.addEventListener('pagehide', clearRequest)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      document.removeEventListener('compositionstart', startComposition, true)
      document.removeEventListener('compositionend', endComposition, true)
      document.removeEventListener('blur', endComposition, true)
      document.removeEventListener('input', syncComposition, true)
      window.removeEventListener('pagehide', clearRequest)
    }
  }, [clearRequest, input, supported])

  return {
    supported,
    requested,
    toggle: (dismissKeyboard: () => void) => {
      const field = input.current
      if (field?.isFocused()) {
        if (composingField.current === (field as unknown)) {
          return 'composing'
        }
        // Close the old editor before changing which EditorInfo the next focus receives.
        dismissKeyboard()
        if (field.isFocused()) {
          return 'focused'
        }
      }
      requestedRef.current = !requestedRef.current
      setRequested(requestedRef.current)
      return 'changed'
    }
  }
}
