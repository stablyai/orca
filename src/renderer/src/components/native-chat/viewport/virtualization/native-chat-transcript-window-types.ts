import type { VirtualItem } from '@tanstack/react-virtual'
import type { ScrollGeometry } from '../scroll/native-chat-autoscroll'
import type { NativeChatAlignEdge } from './use-native-chat-viewport-align'

/** What the transcript's virtual window gives its rows, scroll owner and Find. */
export type NativeChatTranscriptWindow = {
  newKeys: readonly string[] | null
  virtualItems: VirtualItem[]
  visibleRange: { startIndex: number; endIndex: number } | null
  totalSize: number
  /** Heights of the rows last committed by index; after a swap's render, still the outgoing chat's. */
  committedRowSizes: () => { height: number; gap: number; sizes: ReadonlyMap<number, number> }
  scrollMargin: number
  sizerRef: (node: HTMLDivElement | null) => void
  measureRow: React.RefCallback<HTMLDivElement>
  /** Scroll so this element's top meets the top of the viewport. */
  alignToViewportTop: (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  /** Whether a jump is still settling as its target row is measured. */
  isAlignPending: () => boolean
  /** A reader gesture releases the jump's target. */
  cancelAlign: () => void
  releaseEndPin: () => void
  /** Pin through the virtualizer’s scroll owner to avoid competing writes; its last-row end includes trailing chrome. */
  scrollToEnd: () => void
  /** Restore a detached reader offset through the virtualizer's scroll owner. */
  restoreScrollOffset: (offset: number) => void
  markProgrammaticScroll: (offset: number) => void
  /** True when this scroll event is the echo of a registered application write. */
  consumeProgrammaticScroll: (event: Event) => boolean
  /** Latest geometry written by the virtualizer's scroll adapter before its scroll event arrives. */
  takePendingApplicationGeometry: () => ScrollGeometry | null
  /** Rebase a pending end reconcile while the reader takes over this frame. */
  reconcileReaderScroll: (isTakingOver: boolean) => void
  /** Put the reader back on a message after Find folds or unfolds the transcript, or after a choice
   *  of results regroups it (`settles`: heights above the row are still being measured, and
   *  `refocuses` its checkbox if that remounted). */
  restoreFindAnchor: (
    messageId: string,
    offset: number,
    settles?: boolean,
    refocuses?: boolean
  ) => void
  unfoldedForFind: boolean
}
