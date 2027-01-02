import { Component, useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { botUpdateMemberIds } from '../../conversation/slots/native-chat-bot-chat-folds'
import {
  nativeChatSlotIndexOf,
  nativeChatSlotKey
} from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { settleFoldLanding } from '../navigation/use-native-chat-rail-jump-landing'
import {
  nativeChatRowDrawnAbove,
  type NativeChatAlignEdge
} from '../virtualization/use-native-chat-viewport-align'

function withinHeight(offset: number, height: number): number {
  return Math.min(offset, Math.max(0, height - 1))
}

/** Where an open fold's undrawn member should start, judged from the drawn members around it. */
function undrawnMemberTop(members: HTMLElement, at: number, count: number): number {
  const drawn = [...members.querySelectorAll<HTMLElement>(':scope > [data-index]')]
  const before = drawn.findLast((member) => Number(member.dataset.index) < at)
  const after = drawn.find((member) => Number(member.dataset.index) > at)
  const bounds = members.getBoundingClientRect()
  const from = before?.getBoundingClientRect().bottom ?? bounds.top
  const to = after?.getBoundingClientRect().top ?? bounds.bottom
  const first = before ? Number(before.dataset.index) + 1 : 0
  const end = after ? Number(after.dataset.index) : count
  return from + ((to - from) * (at - first)) / Math.max(1, end - first)
}

export function useNativeChatRestoreFindAnchor({
  slots,
  scrollRef,
  virtualizer,
  alignToViewportTop,
  alignIndex,
  latestJump,
  restoreScrollOffset
}: {
  slots: readonly NativeChatTranscriptSlot[]
  scrollRef: React.RefObject<HTMLDivElement | null>
  virtualizer: Pick<
    Virtualizer<HTMLDivElement, Element>,
    'measurementsCache' | 'options' | 'resizeItem'
  >
  alignToViewportTop: (row: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  alignIndex: (index: number, edge: NativeChatAlignEdge, drawnAbove: number) => void
  /** Changes once the reader scrolls on from the restored place, or another jump takes the view. */
  latestJump: () => object | null
  restoreScrollOffset: (offset: number) => void
}): (messageId: string, offset: number, settles?: boolean, refocuses?: boolean) => void {
  const cancelSettling = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => cancelSettling.current?.(), [])
  const regrouped = useRef<(() => void) | undefined>(undefined)
  const restore = useCallback(
    (messageId: string, offset: number, settles: boolean, refocuses: boolean) => {
      cancelSettling.current?.()
      const index = nativeChatSlotIndexOf(slots, messageId)
      if (index < 0) {
        return
      }
      const root = scrollRef.current
      const slot = slots[index]!
      const updates = slot.kind === 'message' ? slot.updates : undefined
      const key = nativeChatSlotKey(slot)
      // By key: older messages can arrive above before the row is drawn.
      const drawnRows = (): HTMLElement[] => [
        ...(root?.querySelectorAll<HTMLElement>('[data-native-chat-window] > [data-index]') ?? [])
      ]
      const slotRow = (): HTMLElement | undefined =>
        drawnRows().find((row) => row.dataset.nativeChatRowKey === key)
      const memberIn = (row: HTMLElement | undefined): HTMLElement | null =>
        row?.querySelector<HTMLElement>(
          `[data-native-chat-bot-fold-member="${CSS.escape(messageId)}"]`
        ) ?? null
      let ownAlign: object | null = null
      const insetIn = (target: HTMLElement): number => {
        if (!settles) {
          return withinHeight(offset, target.offsetHeight)
        }
        const height = target.getBoundingClientRect().height + nativeChatRowDrawnAbove(target)
        // A result closed to less than the reader had scrolled past shows whole instead of a sliver.
        return offset >= height ? 0 : withinHeight(offset, height)
      }
      // A row lands by the list's start as a whole number, which would drift up to 1 px per choice.
      const marginRounding = (target: HTMLElement): number => {
        const rows = settles && root && target.dataset.index ? target.parentElement : null
        return rows && root
          ? rows.getBoundingClientRect().top -
              root.getBoundingClientRect().top +
              root.scrollTop -
              virtualizer.options.scrollMargin
          : 0
      }
      const alignTo = (target: HTMLElement): void => {
        alignToViewportTop(target, 'start', insetIn(target) + marginRounding(target))
        ownAlign = latestJump()
        // Moving in or out of a fold remounts the result, so the box just clicked loses focus.
        if (refocuses && document.activeElement === document.body) {
          target.querySelector<HTMLElement>('[role="checkbox"]')?.focus({ preventScroll: true })
        }
      }
      const land = (): boolean => {
        if (settles) {
          // Rows still count at their heights from before the regroup. Landing by those misplaces this
          // row, and can run past the end, which follows new messages again.
          for (const drawn of drawnRows()) {
            virtualizer.resizeItem(
              Number(drawn.dataset.index),
              drawn.getBoundingClientRect().height
            )
          }
        }
        const row = slotRow()
        if (!row) {
          return false
        }
        const member = memberIn(row)
        const members = row.querySelector<HTMLElement>('[data-native-chat-bot-fold-children]')
        if (settles && !member && members && updates) {
          // A long open fold draws only the members in view: go near this one until it is drawn.
          const at = updates.findIndex((update) => botUpdateMemberIds(update).includes(messageId))
          const memberTop = undrawnMemberTop(members, Math.max(0, at), updates.length)
          const inset = memberTop - row.getBoundingClientRect().top + Math.min(0, offset)
          alignToViewportTop(row, 'start', inset)
          ownAlign = latestJump()
          return false
        }
        // A message refolded behind a collapsed summary keeps the reader on that summary, not past it.
        alignTo(member ?? row)
        return true
      }
      let landed = land()
      if (settles && root && (!landed || updates)) {
        // Land once the row is drawn, then on the result once its place inside a fold is known.
        cancelSettling.current = settleFoldLanding(
          root,
          () => {
            if (!ownAlign || latestJump() !== ownAlign) {
              return null
            }
            if (!landed) {
              landed = land()
            }
            return landed ? memberIn(slotRow()) : null
          },
          alignTo,
          () => {},
          -offset
        )
      }
      if (landed || ownAlign) {
        return
      }
      if (settles) {
        // The row can still count at its height from before the regroup, so aim by its estimate until
        // it is drawn. An offset past that brings its start into view.
        const height = virtualizer.options.estimateSize(index)
        virtualizer.resizeItem(index, height)
        alignIndex(index, 'start', offset < height ? -offset : 0)
        ownAlign = latestJump()
        return
      }
      // The row's own start: an index offset would subtract scroll padding a prior inset jump left behind.
      const item = virtualizer.measurementsCache[index]
      if (item) {
        restoreScrollOffset(item.start + withinHeight(offset, item.size))
      }
    },
    [alignIndex, alignToViewportTop, latestJump, slots, restoreScrollOffset, scrollRef, virtualizer]
  )
  // After the virtualizer's own landing in this commit, which would overwrite an earlier one.
  useLayoutEffect(() => {
    const land = regrouped.current
    regrouped.current = undefined
    land?.()
  })
  return useCallback(
    (messageId, offset, settles = false, refocuses = false) => {
      if (settles) {
        regrouped.current = () => restore(messageId, offset, settles, refocuses)
      } else {
        restore(messageId, offset, settles, refocuses)
      }
    },
    [restore]
  )
}

type Anchor = { messageId: string; offset: number; settles: boolean; refocuses?: boolean }
type Props = {
  unfolded: boolean
  /** Changes when other automation results are chosen to open by default, which regroups the rows. */
  resultChoice?: unknown
  transcript: React.RefObject<HTMLDivElement | null>
  isFollowingEnd: () => boolean
  restore: (messageId: string, offset: number, settles: boolean, refocuses?: boolean) => void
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
      const refocuses = document.activeElement?.matches('[role="checkbox"]')
      return { messageId: heldId, offset: top - drawnTop, settles, refocuses }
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
      // A restore lands a row by what it draws above its top.
      const drawnAbove = settles ? nativeChatRowDrawnAbove(anchor) : 0
      return messageId
        ? { messageId, offset: top - anchor.getBoundingClientRect().top + drawnAbove, settles }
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
      this.props.restore(anchor.messageId, anchor.offset, anchor.settles, anchor.refocuses)
    }
  }

  render(): ReactNode {
    return this.props.children
  }
}
