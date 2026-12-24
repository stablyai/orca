import type { LayoutChangeEvent } from 'react-native'
import type { MobileNativeChatTailViewport } from './mobile-native-chat-tail-viewport'

/** The scroll metrics the tail reads; a native scroll event carries them. */
export type MobileScrollTailMetrics = {
  contentOffset: { y: number }
  contentSize: { height: number }
  layoutMeasurement: { height: number }
}

/** A scroll event as the tail reads it. */
export type MobileScrollTailEvent = { nativeEvent: MobileScrollTailMetrics }

export type MobileNativeChatListHandle = {
  scrollToOffset: (params: { animated: boolean; offset: number }) => void
  scrollToEnd: (params: { animated: boolean }) => void
  hasPreviousMessage?: (keys: readonly string[]) => boolean
  revealPreviousMessage?: (keys: readonly string[], animated: boolean) => void
  /** Puts the drawn row `key`'s start at the top of the view; only the page list draws row keys. */
  scrollRowToTop?: (key: string) => void
  /** Lists that ease their own jumps; others jump. */
  easeToEnd?: () => void
  /** Lists that pin a sent message to the top note which row is newest before the send. */
  expectSentRow?: () => void
  /** That send failed, so no row is coming. */
  forgetSentRow?: () => void
}

export type MobileNativeChatTailFollow = {
  listProps: { ref: (list: MobileNativeChatListHandle | null) => void }
  pageListProps: {
    ref: (list: MobileNativeChatListHandle | null) => void
    isFollowing: () => boolean
    onEndDistance: (fromEnd: number, byReader: boolean) => void
    onPlaceRestored: (scope: string) => void
    pinnedTurn: () => boolean
    onSendPinned: () => void
  }
  showJumpToTail: boolean
  showPreviousMessage: boolean
  /** Latest user and assistant row keys, in document order. The view writes this during render. */
  previousStopsRef: { current: readonly string[] }
  jumpToPreviousMessage: (animated: boolean) => void
  refreshPreviousMessage: () => void
  pinToTail: (event?: LayoutChangeEvent) => void
  pinToTailAfterContentResize: (_width: number, height: number) => void
  jumpToTail: () => void
  /** Runs a send; once it lands, follows the tail unless the list pinned the sent row. */
  sendWithPin: (send: () => Promise<boolean>) => Promise<boolean>
  releaseFollow: () => void
  beginUserScroll: () => void
  endUserDrag: (event: MobileScrollTailEvent) => void
  beginMomentum: () => void
  endMomentum: (event: MobileScrollTailEvent) => void
  scrollMayLoadEarlier: () => boolean
  recordScrollMetrics: (event: MobileScrollTailMetrics) => void
  /** The on-screen part of the list's end, for footer rows that pause work while scrolled away. */
  viewport: MobileNativeChatTailViewport
}
