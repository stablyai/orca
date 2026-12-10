import { useCallback, useEffect, useRef } from 'react'
import type { HostInstance } from 'react-native'
import { botItemAskCommentWhole } from './bot-item-ask-sheet'
import { COMMENT_CARD_WORDS } from './MobileBotItemCommentCard'

type ActivityView = {
  measureView: (done: (span: { top: number; height: number } | null) => void) => void
  endAbove: (row: HostInstance) => void
  jumpToTail: () => void
}

/** The asking comment in the Activity: whether it shows whole there decides if the full-height card
 *  repeats its words, and the Activity can end just above it so they show once. */
export function useBotItemAskComment({
  measureView,
  endAbove: endAboveRow,
  jumpToTail
}: ActivityView) {
  const card = useRef<HostInstance | null>(null)
  const setCard = useCallback((node: HostInstance | null) => {
    card.current = node
  }, [])
  const whole = useCallback(
    () =>
      new Promise<boolean>((resolve) => {
        const node = card.current
        if (!node) {
          resolve(false)
          return
        }
        node.measureInWindow((_x, top, _width, height) =>
          measureView((view) =>
            resolve(
              view !== null && botItemAskCommentWhole({ top, height }, view, COMMENT_CARD_WORDS)
            )
          )
        )
      }),
    [measureView]
  )
  const endAbove = useCallback(() => {
    if (card.current) {
      endAboveRow(card.current)
    }
  }, [endAboveRow])
  return { setCard, whole, endAbove, jumpToTail }
}

/** While the card shows the comment's words, the Activity ends just above the comment, again each time
 *  the card lays out; once it doesn't, the Activity follows its end again. Returns the card's layout
 *  handler, which also reports its height. */
export function useBotItemAskContextAlign(
  contextShown: boolean,
  comment: Pick<ReturnType<typeof useBotItemAskComment>, 'endAbove' | 'jumpToTail'>,
  onHeight: (height: number) => void
): (height: number) => void {
  const aligned = useRef(false)
  const { endAbove, jumpToTail } = comment
  useEffect(() => {
    if (contextShown) {
      aligned.current = true
      // After the taller card lays out, so the view's new bottom is measured.
      const frame = requestAnimationFrame(endAbove)
      return () => cancelAnimationFrame(frame)
    }
    if (aligned.current) {
      aligned.current = false
      jumpToTail()
    }
    return undefined
  }, [contextShown, endAbove, jumpToTail])
  return (height) => {
    onHeight(height)
    if (contextShown) {
      endAbove()
    }
  }
}
