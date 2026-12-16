import { useCallback } from 'react'
import { botUpdateMemberOffset } from './native-chat-layout-anchor'
import type { Virtualizer } from '@tanstack/react-virtual'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { nativeChatTranscriptSlotRow } from '../navigation/use-native-chat-rail-jump-landing'
import type { NativeChatTranscriptWindow } from '../virtualization/native-chat-transcript-window-types'
import {
  nativeChatScrollOffsetWithin,
  type NativeChatAlignEdge
} from '../virtualization/use-native-chat-viewport-align'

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
  virtualizer: Pick<Virtualizer<HTMLDivElement, HTMLDivElement>, 'measurementsCache'>
  alignToViewportTop: (row: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  restoreScrollOffset: (offset: number) => void
}): NativeChatTranscriptWindow['restoreFindAnchor'] {
  return useCallback(
    (messageId, offset, rowOffset) => {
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
        const inner =
          !member && rowOffset !== undefined ? botUpdateMemberOffset(row, messageId) : undefined
        // A message refolded behind a collapsed summary keeps the reader on that summary, not past it.
        alignToViewportTop(
          target,
          'start',
          withinHeight(
            inner !== undefined ? inner + offset : member ? offset : (rowOffset ?? offset),
            target.offsetHeight
          )
        )
        return
      }
      // The row's own start: an index offset would subtract scroll padding a prior inset jump left behind.
      const item = virtualizer.measurementsCache[index]
      if (item) {
        const top = item.start + withinHeight(rowOffset ?? offset, item.size)
        const transcript = scrollRef.current?.querySelector<HTMLElement>(
          '[data-native-chat-window]'
        )
        if (rowOffset !== undefined && transcript && scrollRef.current) {
          alignToViewportTop(
            transcript,
            'start',
            top - (nativeChatScrollOffsetWithin(transcript, scrollRef.current) ?? 0)
          )
        } else {
          restoreScrollOffset(top)
        }
      }
    },
    [alignToViewportTop, slots, restoreScrollOffset, scrollRef, virtualizer]
  )
}
