import { useEffect, useRef, useState, type RefObject } from 'react'
import { motionSafeScrollBehavior } from '../../../hooks/theme/usePrefersReducedMotion'
import {
  resolveNativeChatAnnotationRange,
  type NativeChatAnnotationAnchor
} from './native-chat-annotation-anchor'
import type { NativeChatMessageListHandle } from '../messages/actions/use-native-chat-reveal-latest'
export type NativeChatAnnotationNavigation = Partial<
  Pick<NativeChatMessageListHandle, 'revealFindRow'>
>

export function useNativeChatAnnotationLocate(
  rootRef: RefObject<HTMLElement | null>,
  scopeKey: string | undefined,
  enabled: boolean,
  messageListRef?: RefObject<NativeChatAnnotationNavigation | null>
) {
  const [missingScope, setMissingScope] = useState<string>()
  const cancelRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    return () => cancelRef.current?.()
  }, [scopeKey, enabled])
  const locate = (anchor: NativeChatAnnotationAnchor): void => {
    cancelRef.current?.()
    setMissingScope(undefined)
    const root = rootRef.current
    if (!root || !enabled) {
      return
    }
    const reveal = (): boolean => {
      const range = resolveNativeChatAnnotationRange(root, anchor)
      const element = range?.startContainer.parentElement
      if (!element) {
        return false
      }
      element.scrollIntoView({ block: 'center', behavior: motionSafeScrollBehavior() })
      return true
    }
    const requested = messageListRef?.current?.revealFindRow
    if (!requested && reveal()) {
      return
    }
    if (!requested) {
      setMissingScope(scopeKey)
      return
    }
    requested(anchor.messageId)
    const observer = new MutationObserver(() => {
      if (reveal()) {
        cancel()
      }
    })
    const timeout = window.setTimeout(() => {
      cancel()
      setMissingScope(scopeKey)
    }, 2000)
    const frame = window.requestAnimationFrame(() => {
      if (reveal()) {
        cancel()
      }
    })
    const cancel = (): void => {
      observer.disconnect()
      window.clearTimeout(timeout)
      window.cancelAnimationFrame(frame)
      cancelRef.current = null
    }
    cancelRef.current = cancel
    observer.observe(root, { childList: true, subtree: true, characterData: true })
  }
  return {
    locate,
    missingOriginal: scopeKey !== undefined && missingScope === scopeKey,
    resetMissingOriginal: () => setMissingScope(undefined)
  }
}
