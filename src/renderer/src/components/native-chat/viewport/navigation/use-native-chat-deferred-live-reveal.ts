import { useCallback, useEffect, useRef } from 'react'
import type { HistoryJumpResult, NativeChatHistoryJumpTarget } from './use-native-chat-history-jump'

type DeferredLiveReveal = { id: string; onFailed?: () => void; maxPages: number }

/** Reveals an item, deferring bounded paging until an older history window returns to live state. */
export function useNativeChatDeferredLiveReveal(args: {
  ownerKey: string
  isVisible: boolean
  returnToLive?: () => void
  startHistoryJump: (
    target: NativeChatHistoryJumpTarget,
    settled?: (result: HistoryJumpResult) => void
  ) => void
  abortHistoryJump: () => void
  cancelRailJump: () => void
  readerLeavesEnd: () => void
}) {
  const {
    ownerKey,
    isVisible,
    returnToLive,
    startHistoryJump,
    abortHistoryJump,
    cancelRailJump,
    readerLeavesEnd
  } = args
  const pendingRef = useRef<DeferredLiveReveal | null>(null)
  const revealRef = useRef<AbortController | null>(null)
  const beginNavigation = useCallback(() => {
    revealRef.current?.abort()
    revealRef.current = null
    pendingRef.current = null
    abortHistoryJump()
    cancelRailJump()
  }, [abortHistoryJump, cancelRailJump])
  useEffect(() => {
    return () => {
      revealRef.current?.abort()
      pendingRef.current = null
    }
  }, [ownerKey, isVisible])
  useEffect(() => {
    const pending = pendingRef.current
    if (!pending || returnToLive !== undefined || !isVisible) {
      return
    }
    pendingRef.current = null
    startHistoryJump(
      { kind: 'item', unfold: true, id: pending.id, budget: { pages: pending.maxPages } },
      (result) => {
        if (result !== 'landed') {
          pending.onFailed?.()
        }
      }
    )
  }, [isVisible, returnToLive, startHistoryJump])
  const revealItem = useCallback(
    (id: string, onFailed?: () => void, maxPages = 0) => {
      beginNavigation()
      const controller = new AbortController()
      revealRef.current = controller
      readerLeavesEnd()
      if (maxPages > 0 && returnToLive !== undefined) {
        pendingRef.current = { id, onFailed, maxPages }
        returnToLive()
        return controller.signal
      }
      startHistoryJump(
        { kind: 'item', unfold: true, id, budget: { pages: maxPages } },
        (result) => {
          if (result !== 'landed') {
            onFailed?.()
          }
        }
      )
      return controller.signal
    },
    [beginNavigation, readerLeavesEnd, returnToLive, startHistoryJump]
  )
  return { beginNavigation, revealItem }
}
