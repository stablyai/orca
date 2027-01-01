import type { ScrollableList } from './list-place'

// The react-native-web VirtualizedList inside a FlatList or SectionList; a ScrollView has none.
type VirtualRows = {
  _frames: Readonly<Record<string, unknown>>
  _scrollMetrics: { offset: number; velocity: number; contentLength: number }
  _updateCellsToRender: () => void
  _hiPriInProgress?: boolean
  forceUpdate: (then: () => void) => void
}

export type ListPlace = {
  y: number
  /** Where every row was measured. A search measures its matches again, at their places among the matches. */
  frames?: VirtualRows['_frames']
}

function virtualRows(list: ScrollableList): VirtualRows | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both are private refs, read as possibly missing.
  const { _wrapperListRef, _listRef } = list as {
    _wrapperListRef?: { _listRef?: VirtualRows }
    _listRef?: VirtualRows
  }
  const rows = _wrapperListRef?._listRef ?? _listRef
  // Private names, so a react-native-web that renamed one gets the plain scroll.
  return rows?._scrollMetrics && typeof rows._updateCellsToRender === 'function' ? rows : undefined
}

export function readListPlace(list: ScrollableList): ListPlace {
  const frames = virtualRows(list)?._frames
  return {
    y: list.getScrollResponder()?.getNativeScrollRef()?.scrollTop ?? 0,
    frames: frames && { ...frames }
  }
}

/** Shows the list at `place` with no motion. */
export function showListPlace(list: ScrollableList, { y, frames }: ListPlace): void {
  const view = list.getScrollResponder()
  const node = view?.getNativeScrollRef()
  const rows = virtualRows(list)
  const scroll = () => view?.scrollTo({ y, animated: false })
  if (!node || !rows || !frames) {
    scroll()
    return
  }
  // The rows first, in one step with the scroll: the browser's own scroll event draws them blank frames later.
  rows._frames = frames
  rows._scrollMetrics = {
    ...rows._scrollMetrics,
    offset: y,
    velocity: 0,
    contentLength: Math.max(node.scrollHeight, y + node.offsetHeight)
  }
  // One pass draws what is in sight. The list may have queued it just now, and unflagged it adds a batch in the same frame.
  if (!rows._hiPriInProgress) {
    rows._hiPriInProgress = true
    rows._updateCellsToRender()
  }
  rows.forceUpdate(scroll)
}
