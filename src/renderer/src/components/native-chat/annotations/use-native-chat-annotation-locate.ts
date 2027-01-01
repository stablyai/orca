import { useEffect, useRef, useState, type RefObject } from 'react'
import { motionSafeScrollBehavior } from '../../../hooks/theme/usePrefersReducedMotion'
import {
  nativeChatFindGeometry,
  nativeChatFindScrollDelta
} from '../viewport/find/native-chat-find-visibility'
import {
  hasNativeChatAnnotationMessage,
  resolveNativeChatAnnotationRange
} from './native-chat-annotation-anchor'
import type { NativeChatAnnotationAnchor } from '@/store/native-chat/annotations/native-chat-annotations-store'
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
  revealMatch?: NativeChatMessageListHandle['revealFindMatch'],
  align?: 'center'
): void {
  if (revealMatch) {
    revealMatch(range, null, align)
    return
  }
  const transcript = root.querySelector<HTMLElement>('[data-native-chat-scroll]')
  const rect = range.getBoundingClientRect?.()
  if (transcript && rect && (rect.width > 0 || rect.height > 0)) {
    const geometry = nativeChatFindGeometry(transcript)
    geometry.scrollIntoBoxes(range)
    if (align !== 'center' && geometry.inView(range, null)) {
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
    let navigation: AbortSignal | void
    const reveal = (align?: 'center'): boolean => {
      const range = resolveNativeChatAnnotationRange(root, anchor)
      if (navigation?.aborted || !range?.startContainer.parentElement) {
        return false
      }
      messageListRef?.current?.cancelNavigation?.()
      scrollAnnotationRangeIntoView(root, range, messageListRef?.current?.revealFindMatch, align)
      return true
    }
    if (reveal()) {
      return
    }
    // Message is already in the DOM but the quote did not resolve: paging cannot bring it back.
    if (hasNativeChatAnnotationMessage(root, anchor.messageId)) {
      messageListRef?.current?.cancelNavigation?.()
      setMissingScope(scopeKey)
      return
    }
    const requested =
      messageListRef?.current?.revealMessageRow ?? messageListRef?.current?.revealFindRow
    if (!requested) {
      setMissingScope(scopeKey)
      return
    }
    let settled = false
    let mountedCheckFrame = 0
    const markMissing = (): void => {
      if (settled) {
        return
      }
      cancel()
      messageListRef?.current?.cancelNavigation?.()
      setMissingScope(scopeKey)
    }
    const checkOrFailIfMounted = (): void => {
      if (settled) {
        return
      }
      // A history jump aligns the row's first line under the pane title.
      if (reveal('center')) {
        cancel()
        return
      }
      if (!mountedCheckFrame && hasNativeChatAnnotationMessage(root, anchor.messageId)) {
        mountedCheckFrame = window.requestAnimationFrame(() => {
          mountedCheckFrame = 0
          if (settled) {
            return
          }
          if (reveal('center')) {
            cancel()
          } else if (hasNativeChatAnnotationMessage(root, anchor.messageId)) {
            markMissing()
          }
        })
      }
    }
    const observer = new MutationObserver(checkOrFailIfMounted)
    const timeoutMs = messageListRef?.current?.revealMessageRow ? 10_000 : 2000
    const timeout = window.setTimeout(markMissing, timeoutMs)
    const frame = window.requestAnimationFrame(checkOrFailIfMounted)
    const cancel = (): void => {
      settled = true
      navigation?.removeEventListener('abort', cancel)
      observer.disconnect()
      window.clearTimeout(timeout)
      window.cancelAnimationFrame(frame)
      if (mountedCheckFrame) {
        window.cancelAnimationFrame(mountedCheckFrame)
        mountedCheckFrame = 0
      }
      cancelRef.current = null
    }
    cancelRef.current = cancel
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    navigation = requested(anchor.messageId, () => {
      if (!settled) {
        cancel()
        setMissingScope(scopeKey)
      }
    })
    if (navigation?.aborted) {
      cancel()
    } else if (!settled) {
      navigation?.addEventListener('abort', cancel, { once: true })
    }
  }
  return {
    locate,
    missingOriginal: scopeKey !== undefined && missingScope === scopeKey,
    resetMissingOriginal: () => setMissingScope(undefined)
  }
}
