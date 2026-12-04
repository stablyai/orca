import { Component, useCallback, type ReactNode } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatTranscriptSlotRow } from '../navigation/use-native-chat-rail-jump-landing'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'

function withinHeight(offset: number, height: number): number {
  return Math.min(offset, Math.max(0, height - 1))
}

export function useNativeChatRestoreFindAnchor({
  slots,
  scrollRef,
  virtualizer,
  alignToViewportTop,
  restoreScrollOffset
}: {
  slots: readonly NativeChatTranscriptSlot[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  virtualizer: Pick<
    Virtualizer<HTMLDivElement, HTMLDivElement>,
    'getOffsetForIndex' | 'measurementsCache'
  >
  alignToViewportTop: (row: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  restoreScrollOffset: (offset: number) => void
}): (messageId: string, offset: number) => void {
  return useCallback(
    (messageId, offset) => {
      const index = nativeChatSlotIndexOf(slots, messageId)
      if (index < 0) {
        return
      }
      const row = nativeChatTranscriptSlotRow(scrollRef.current, index)
      if (row) {
        const member = row.querySelector<HTMLElement>(
          `[data-native-chat-bot-fold-member="${CSS.escape(messageId)}"]`
        )
        const target = member ?? row
        // A message refolded behind a collapsed summary keeps the reader on that summary, not past it.
        alignToViewportTop(target, 'start', withinHeight(offset, target.offsetHeight))
        return
      }
      const estimate = virtualizer.getOffsetForIndex(index, 'start')
      if (estimate) {
        const size = virtualizer.measurementsCache[index]?.size
        restoreScrollOffset(estimate[0] + (size ? withinHeight(offset, size) : offset))
      }
    },
    [alignToViewportTop, slots, restoreScrollOffset, scrollRef, virtualizer]
  )
}

type Anchor = { messageId: string; offset: number }
type Props = {
  unfolded: boolean
  transcript: React.RefObject<HTMLDivElement | null>
  isFollowingEnd: () => boolean
  restore: (messageId: string, offset: number) => void
  children: ReactNode
}

/** Capture the reader's position before Find replaces the folded layout. */
export class NativeChatFindLayoutAnchor extends Component<
  Props,
  Record<string, never>,
  Anchor | null
> {
  getSnapshotBeforeUpdate(previous: Props): Anchor | null {
    const transcript = this.props.transcript.current
    const scroll = transcript?.closest('[data-native-chat-scroll]')
    if (
      !transcript ||
      !scroll ||
      previous.unfolded === this.props.unfolded ||
      this.props.isFollowingEnd()
    ) {
      return null
    }
    const top = scroll.getBoundingClientRect().top
    for (const row of transcript.querySelectorAll<HTMLElement>(
      ':scope > [data-native-chat-row-key]'
    )) {
      if (row.getBoundingClientRect().bottom <= top) {
        continue
      }
      const member = [
        ...row.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-member]')
      ].find((element) => element.getBoundingClientRect().bottom > top)
      const anchor = member && member.getBoundingClientRect().top <= top ? member : row
      const messageId =
        anchor.dataset.nativeChatBotFoldMember ??
        row.dataset.nativeChatMessageId ??
        row.dataset.nativeChatRowKey
      return messageId ? { messageId, offset: top - anchor.getBoundingClientRect().top } : null
    }
    return null
  }

  componentDidUpdate(
    _previous: Props,
    _state: Record<string, never>,
    anchor: Anchor | null = null
  ): void {
    if (anchor) {
      this.props.restore(anchor.messageId, anchor.offset)
    }
  }

  render(): ReactNode {
    return this.props.children
  }
}
