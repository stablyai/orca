import { Component, useCallback, useEffect, useRef, type ReactNode } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { nativeChatSlotIndexOf } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import {
  nativeChatTranscriptSlotRow,
  settleFoldLanding
} from '../navigation/use-native-chat-rail-jump-landing'
import {
  nativeChatRowDrawnAbove,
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
  alignIndex,
  heldAlign,
  restoreScrollOffset
}: {
  slots: readonly NativeChatTranscriptSlot[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  virtualizer: Pick<Virtualizer<HTMLDivElement, HTMLDivElement>, 'measurementsCache'>
  alignToViewportTop: (row: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  alignIndex: (index: number, edge: NativeChatAlignEdge, drawnAbove: number) => void
  /** Changes once the reader scrolls on from the restored place, or another jump takes the view. */
  heldAlign: () => object | null
  restoreScrollOffset: (offset: number) => void
}): (messageId: string, offset: number, settles?: boolean) => void {
  const cancelSettling = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => cancelSettling.current?.(), [])
  return useCallback(
    (messageId, offset, settles = false) => {
      cancelSettling.current?.()
      const index = nativeChatSlotIndexOf(slots, messageId)
      if (index < 0) {
        return
      }
      const root = scrollRef.current
      const row = nativeChatTranscriptSlotRow(root, index)
      const memberIn = (slotRow: HTMLElement | null): HTMLElement | null =>
        slotRow?.querySelector<HTMLElement>(
          `[data-native-chat-bot-fold-member="${CSS.escape(messageId)}"]`
        ) ?? null
      const slot = slots[index]
      let ownAlign: object | null = null
      if (settles && root && slot?.kind === 'message' && slot.updates) {
        // The fold may not be drawn yet; land on it, then on the result once its place inside is known.
        cancelSettling.current = settleFoldLanding(
          root,
          () =>
            ownAlign && heldAlign() === ownAlign
              ? memberIn(nativeChatTranscriptSlotRow(root, index))
              : null,
          (target) => {
            alignToViewportTop(target, 'start', withinHeight(offset, target.offsetHeight))
            ownAlign = heldAlign()
          },
          () => {},
          -offset
        )
      }
      if (row) {
        const target = memberIn(row) ?? row
        // A message refolded behind a collapsed summary keeps the reader on that summary, not past it.
        alignToViewportTop(target, 'start', withinHeight(offset, target.offsetHeight))
        ownAlign = heldAlign()
        return
      }
      // A fold that just lost results counts at its old height until measured, so only a target the
      // virtualizer keeps correcting lands right.
      if (settles) {
        alignIndex(index, 'start', -offset)
        ownAlign = heldAlign()
        return
      }
      // The row's own start: an index offset would subtract scroll padding a prior inset jump left behind.
      const item = virtualizer.measurementsCache[index]
      if (item) {
        restoreScrollOffset(item.start + withinHeight(offset, item.size))
      }
    },
    [alignIndex, alignToViewportTop, heldAlign, slots, restoreScrollOffset, scrollRef, virtualizer]
  )
}

type Anchor = { messageId: string; offset: number; settles: boolean }
type Props = {
  unfolded: boolean
  /** Changes when other automation results are chosen to open by default, which regroups the rows. */
  resultChoice?: unknown
  transcript: React.RefObject<HTMLDivElement | null>
  isFollowingEnd: () => boolean
  restore: (messageId: string, offset: number, settles: boolean) => void
  children: ReactNode
}

const anchorId = (row: HTMLElement | null | undefined): string | undefined =>
  row?.dataset.nativeChatBotFoldMember ??
  row?.dataset.nativeChatMessageId ??
  row?.dataset.nativeChatRowKey

/** The row holding focus, such as the result whose box was just clicked. */
function focusedRow(transcript: HTMLElement): HTMLElement | null {
  const focused = document.activeElement
  return focused !== null && transcript.contains(focused)
    ? focused.closest<HTMLElement>('[data-native-chat-bot-fold-member], [data-native-chat-row-key]')
    : null
}

/** Capture the reader's position before Find, or a new choice of results, replaces the folded layout. */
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
      (previous.unfolded === this.props.unfolded &&
        previous.resultChoice === this.props.resultChoice) ||
      this.props.isFollowingEnd()
    ) {
      return null
    }
    const { top, bottom } = scroll.getBoundingClientRect()
    const settles = previous.unfolded === this.props.unfolded
    // The clicked result stays under the pointer, whatever opens above it.
    const held = settles ? focusedRow(transcript) : null
    const heldId = anchorId(held)
    const heldRect = held?.getBoundingClientRect()
    if (held && heldId && heldRect && heldRect.top < bottom && heldRect.bottom > top) {
      const drawnTop = heldRect.top - nativeChatRowDrawnAbove(held)
      return { messageId: heldId, offset: top - drawnTop, settles }
    }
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
      const messageId = anchorId(anchor) ?? anchorId(row)
      return messageId
        ? { messageId, offset: top - anchor.getBoundingClientRect().top, settles }
        : null
    }
    return null
  }

  componentDidUpdate(
    _previous: Props,
    _state: Record<string, never>,
    anchor: Anchor | null = null
  ): void {
    if (anchor) {
      this.props.restore(anchor.messageId, anchor.offset, anchor.settles)
    }
  }

  render(): ReactNode {
    return this.props.children
  }
}
