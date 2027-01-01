import type { RefObject } from 'react'
import type { HostInstance } from 'react-native'
import type { SharedValue } from 'react-native-reanimated'

/** What a page and the swipe on it tell each other, read as the finger moves and not on a render. */
export type InnerPageSwipe = {
  /** The page is already leaving, or slides over one Back won't show: a swipe keeps its hands off. */
  closing: boolean
  /** How fast a committed swipe let go, in widths per second, until the close it asked for takes it. */
  speed: number | null
}

/** A page pushed inside a screen or a sheet, as the pagers in BottomDrawer draw it. */
export type InnerPage = {
  /** The box the page slides in. */
  box: RefObject<HostInstance | null>
  /** 0 shows the page; 1 parks it one width to the right. */
  slide: SharedValue<number>
  swipe: RefObject<InnerPageSwipe>
  /** From a swipe's first step until the page is home again: draw what lies under it. */
  onHold: (held: boolean) => void
}

/** The app's own copies of these pages have no streamed edge swipe; on the page, the sibling follows it. */
export function useInnerPageSwipe(_page: InnerPage, _open: boolean): void {}
