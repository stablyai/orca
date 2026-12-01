import { useCallback, useEffect, useRef } from 'react'
import type { NativeChatFindTarget } from './use-native-chat-host-find'
import { nativeChatFindTargetRange, openNativeChatFindFold } from './native-chat-find-target'

export function useNativeChatFindJump({
  target,
  isVisible,
  activate,
  revealEntry,
  revealMatch
}: {
  target: NativeChatFindTarget | null | undefined
  isVisible: boolean
  activate: (matches: readonly Range[], index: number) => void
  revealEntry?: (entryId: string, sequence?: number) => (() => void) | null
  revealMatch: (match: Range) => void
}): (column: Element | null, matches: readonly Range[], found: readonly Range[]) => void {
  // The host navigation already scrolled to, and the one whose row was asked to draw.
  const revealedRef = useRef<{ shown: number; drawn: number }>({ shown: -1, drawn: -1 })
  const stopJump = useRef<(() => void) | null>(null)
  const navigationId = target?.navigationId
  useEffect(() => {
    return () => {
      stopJump.current?.()
      stopJump.current = null
    }
  }, [isVisible, navigationId])

  return useCallback(
    (column: Element | null, matches: readonly Range[], found: readonly Range[]) => {
      if (!target) {
        activate(matches, -1)
        return
      }
      const range = nativeChatFindTargetRange(column, found, target)
      const revealed = revealedRef.current
      if (range) {
        const index = matches.indexOf(range)
        activate(matches, index)
        if (index === -1) {
          if (!target.restoreOnly) {
            openNativeChatFindFold(column, range)
          }
          return
        }
        if (!target.restoreOnly && revealed.shown !== target.navigationId) {
          revealed.shown = target.navigationId
          revealMatch(range)
        }
        return
      }
      activate(matches, -1)
      // Not drawn yet: draw its row (reading older history if needed); its mount searches again.
      if (!target.restoreOnly && revealed.drawn !== target.navigationId) {
        const cancel = column && revealEntry?.(target.entryId, target.sequence)
        if (cancel) {
          revealed.drawn = target.navigationId
          stopJump.current = cancel
        }
      }
    },
    [activate, revealEntry, revealMatch, target]
  )
}
