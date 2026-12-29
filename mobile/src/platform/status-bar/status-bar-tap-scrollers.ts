type StatusBarTapScroller = {
  /** Answers the tap itself, for a list that draws only the rows near the reader. */
  tapped?: () => void
  /** Before each step of a scroll the tap started, for a list that tells the reader's scrolls from its own. */
  scrolling?: () => void
}

const scrollers = new WeakMap<object, StatusBarTapScroller>()

export const statusBarTapScroller = (node: object): StatusBarTapScroller | undefined =>
  scrollers.get(node)

/** What a scroller does about a tap on the iOS status bar beyond scrolling to its top and back. */
export function registerStatusBarTapScroller(node: object, scroller: StatusBarTapScroller): void {
  scrollers.set(node, scroller)
}
