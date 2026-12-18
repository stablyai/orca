import { useEffect, useRef, useState, type RefObject } from 'react'
import { motionSafeScrollBehavior } from '../../../hooks/theme/usePrefersReducedMotion'
import {
  nativeChatFindGeometry,
  nativeChatFindScrollDelta
} from '../viewport/find/native-chat-find-visibility'
import {
  resolveNativeChatAnnotationRange,
  type NativeChatAnnotationAnchor
} from './native-chat-annotation-anchor'
import type { NativeChatMessageListHandle } from '../messages/actions/use-native-chat-reveal-latest'

export type NativeChatAnnotationNavigation = Partial<
  Pick<
    NativeChatMessageListHandle,
    'cancelNavigation' | 'revealFindRow' | 'revealFindMatch' | 'revealMessageRow'
  >
>

function scrollAnnotationRangeIntoView(
  root: HTMLElement,
  range: Range,
  revealMatch?: NativeChatMessageListHandle['revealFindMatch']
): void {
  if (revealMatch) {
    revealMatch(range, null)
    return
  }
  const transcript = root.querySelector<HTMLElement>('[data-native-chat-scroll]')
  const rect = range.getBoundingClientRect?.()
  if (transcript && rect && (rect.width > 0 || rect.height > 0)) {
    const geometry = nativeChatFindGeometry(transcript)
    geometry.scrollIntoBoxes(range)
    if (geometry.inView(range, null)) {
      return
    }
    const delta = nativeChatFindScrollDelta(
      range.getBoundingClientRect(),
      transcript.getBoundingClientRect(),
      null
    )
    const maxScrollTop = Math.max(0, transcript.scrollHeight - transcript.clientHeight)
    const target = Math.min(Math.max(transcript.scrollTop + delta, 0), maxScrollTop)
    if (Math.abs(target - transcript.scrollTop) >= 1) {
      transcript.scrollTop = target
    }
    return
  }
  range.startContainer.parentElement?.scrollIntoView({
    block: 'center',
    behavior: motionSafeScrollBehavior()
  })
}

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
    const reveal = (cancelPending = false): boolean => {
      const range = resolveNativeChatAnnotationRange(root, anchor)
      if (!range?.startContainer.parentElement) {
        return false
      }
      if (cancelPending) {
        messageListRef?.current?.cancelNavigation?.()
      }
      scrollAnnotationRangeIntoView(root, range, messageListRef?.current?.revealFindMatch)
      return true
    }
    if (reveal(true)) {
      return
    }
    const requested =
      messageListRef?.current?.revealMessageRow ?? messageListRef?.current?.revealFindRow
    if (!requested) {
      setMissingScope(scopeKey)
      return
    }
    let settled = false
    const observer = new MutationObserver(() => {
      if (reveal()) {
        cancel()
      }
    })
    const timeoutMs = messageListRef?.current?.revealMessageRow ? 10_000 : 2000
    const timeout = window.setTimeout(() => {
      cancel()
      messageListRef?.current?.cancelNavigation?.()
      setMissingScope(scopeKey)
    }, timeoutMs)
    const frame = window.requestAnimationFrame(() => {
      if (reveal()) {
        cancel()
      }
    })
    const cancel = (): void => {
      settled = true
      observer.disconnect()
      window.clearTimeout(timeout)
      window.cancelAnimationFrame(frame)
      cancelRef.current = null
    }
    cancelRef.current = cancel
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    requested(anchor.messageId, () => {
      if (!settled) {
        cancel()
        setMissingScope(scopeKey)
      }
    })
  }
  return {
    locate,
    missingOriginal: scopeKey !== undefined && missingScope === scopeKey,
    resetMissingOriginal: () => setMissingScope(undefined)
  }
}
