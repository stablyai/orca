import type { RefObject, UIEventHandler } from 'react'
import type { ReaderGesture, ScrollGeometry } from './native-chat-autoscroll'
import type { NativeChatAlignEdge } from '../virtualization/use-native-chat-viewport-align'

export type NativeChatTranscriptScrollOptions = {
  scrollRef: RefObject<HTMLDivElement | null>
  contentRef: RefObject<HTMLDivElement | null>
  /** Pass a count to follow row changes synchronously in addition to observed resizes. */
  itemCount: number | undefined
  /** Changes when a batch of rows lands, which pins the end at once instead of gliding to it. */
  landing?: string
  isWorking: boolean
  /** Whether the list draws a row after the transcript (live activity or a wait). */
  showsTailRow: boolean
  isVisible: boolean
  /** Changes only when the reader toggles a settled turn. */
  turnToggleRevision?: number
  alignToViewportTop: (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  isAlignPending: () => boolean
  scrollToEnd: () => void
  restoreScrollOffset: (offset: number) => void
  consumeProgrammaticScroll: (event: Event, previousGeometry: ScrollGeometry | null) => boolean
  takePendingApplicationGeometry?: () => ScrollGeometry | null
  reconcileReaderScroll: (isTakingOver: boolean) => void
  onLeaveEnd?: () => void
  onScrollUp?: () => void
  onReturnToEnd?: (reason?: 'send') => void
  /** A turn toggle or shrinking content, not the reader's own movement, brought back the end. */
  onToggleResumesFollowing?: () => void
  /** Identifies the transcript shown; changing it resets scroll/follow refs for the incoming chat. */
  transcriptKey?: string
}

export type NativeChatTranscriptScroll = {
  showJump: boolean
  recordReaderScroll: () => void
  onScroll: UIEventHandler<HTMLDivElement>
  scrollToBottom: (reason?: 'send') => void
  /** Following, or close enough to the end that Jump to latest stays hidden. */
  readerAtEnd: () => boolean
  /** Re-pin to the end if currently following (e.g., after a windowed slot remount transiently clamps). */
  repinIfFollowing: () => void
  scrollMessageToTop: (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  /** A reader gesture left the end: the only thing besides a row jump that stops following. */
  readerLeavesEnd: () => void
  /** Explicit older-history paging intent: leaves the end and marks upward paging. */
  readerPagesOlder: () => void
  /** Stops following without browsing older history; the result follows again if the end is still there. */
  holdPlace: () => () => void
  isFollowingEnd: () => boolean
  forwardedGesture: (gesture: ReaderGesture) => void
}
