import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  didKeyDownAlreadySendBeforeInputKey,
  getRemoteBrowserProxyBeforeInputKey,
  isRemoteBrowserLineBreakInput
} from './remote-browser-keyboard'

/**
 * Attaches a native `beforeinput` listener to the keyboard proxy via a stable callback ref so
 * Android IME Backspace/Delete/Enter work on an empty proxy even when the proxy mounts after the
 * first stream frame, without rebinding on frame renders or double-sending desktop keydowns.
 */
export function useRemoteBrowserProxyBeforeInput({
  keyboardProxyRef,
  onBeforeInputKey
}: {
  keyboardProxyRef?: React.RefObject<HTMLTextAreaElement | null>
  onBeforeInputKey: (key: string) => boolean
}): {
  attachKeyboardProxy: (node: HTMLTextAreaElement | null) => void
  noteKeyDownStart: () => void
  noteKeyDownSent: (key: string) => void
  resetProxyKeyState: () => void
  resetAllProxyInputState: () => void
  consumeSuppressedLineBreakInput: (event: {
    nativeEvent: Event
    currentTarget: HTMLTextAreaElement
  }) => boolean
} {
  const onBeforeInputKeyRef = useRef(onBeforeInputKey)
  useLayoutEffect(() => {
    onBeforeInputKeyRef.current = onBeforeInputKey
  }, [onBeforeInputKey])
  const lastKeyDownSentRef = useRef<string | null>(null)
  const suppressedLineBreakInputRef = useRef(false)
  const attachedProxyRef = useRef<HTMLTextAreaElement | null>(null)
  const detachListenerRef = useRef<(() => void) | null>(null)

  const detachListener = useCallback((): void => {
    detachListenerRef.current?.()
    detachListenerRef.current = null
    attachedProxyRef.current = null
  }, [])

  useEffect(() => detachListener, [detachListener])

  const attachKeyboardProxy = useCallback(
    (node: HTMLTextAreaElement | null): void => {
      if (keyboardProxyRef) {
        keyboardProxyRef.current = node
      }
      if (attachedProxyRef.current === node) {
        return
      }
      detachListener()
      if (!node) {
        return
      }
      const onBeforeInput = (event: Event): void => {
        if (!(event instanceof InputEvent) || event.defaultPrevented) {
          return
        }
        const key = getRemoteBrowserProxyBeforeInputKey({
          inputType: event.inputType,
          isComposing: event.isComposing,
          currentTarget: node
        })
        if (!key) {
          return
        }
        if (didKeyDownAlreadySendBeforeInputKey(lastKeyDownSentRef.current, key)) {
          lastKeyDownSentRef.current = null
          event.preventDefault()
          if (key === 'Enter') {
            suppressedLineBreakInputRef.current = true
          }
          return
        }
        if (onBeforeInputKeyRef.current(key)) {
          event.preventDefault()
          if (key === 'Enter') {
            suppressedLineBreakInputRef.current = true
          }
        }
      }
      // Native listener: React's onBeforeInput only synthesizes text/composition commits, not deletions.
      node.addEventListener('beforeinput', onBeforeInput)
      attachedProxyRef.current = node
      detachListenerRef.current = () => {
        node.removeEventListener('beforeinput', onBeforeInput)
      }
    },
    [detachListener, keyboardProxyRef]
  )

  const noteKeyDownStart = useCallback((): void => {
    lastKeyDownSentRef.current = null
    suppressedLineBreakInputRef.current = false
  }, [])

  const noteKeyDownSent = useCallback((key: string): void => {
    lastKeyDownSentRef.current = key
  }, [])

  const resetProxyKeyState = useCallback((): void => {
    lastKeyDownSentRef.current = null
  }, [])

  const resetAllProxyInputState = useCallback((): void => {
    lastKeyDownSentRef.current = null
    suppressedLineBreakInputRef.current = false
  }, [])

  const consumeSuppressedLineBreakInput = useCallback(
    (event: { nativeEvent: Event; currentTarget: HTMLTextAreaElement }): boolean => {
      const wasSuppressed = suppressedLineBreakInputRef.current
      suppressedLineBreakInputRef.current = false
      if (!wasSuppressed || !isRemoteBrowserLineBreakInput(event)) {
        return false
      }
      event.currentTarget.value = ''
      return true
    },
    []
  )

  return {
    attachKeyboardProxy,
    noteKeyDownStart,
    noteKeyDownSent,
    resetProxyKeyState,
    resetAllProxyInputState,
    consumeSuppressedLineBreakInput
  }
}
