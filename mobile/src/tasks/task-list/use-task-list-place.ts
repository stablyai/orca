import { useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { scrollListToTop } from '../../components/list/scroll-to-top'
import type { FlatList, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import type { TaskListEntry } from '../mobile-tasks-project-workspace-types'

// Within a row's height of the top, new rows above are in sight.
const AT_TOP = 40
// About a screen of rows.
const FIRST_ROWS = 10

export type TaskTabLists = {
  /** Per tab, how far down its list was left and how many rows reach that far. */
  places: Map<string, { listId: string; y: number; rows: number }>
  /** Takes the open tab's list to its top; null while it shows no rows. */
  toTop: RefObject<(() => void) | null>
}

export const newTaskTabLists = (): TaskTabLists => ({
  places: new Map(),
  toTop: { current: null }
})

/** Opens a tab's list where it was left, unless a search or filter has made it another list. */
export function useTaskListPlace(args: {
  tabLists: TaskTabLists
  tab: string
  listId: string
  entries: readonly TaskListEntry[]
  /** Some rows are still to come; those here alone can be too short. */
  filling: boolean
}) {
  const { tab, listId, entries, filling } = args
  const { places, toTop } = args.tabLists
  const list = useRef<FlatList<TaskListEntry>>(null)
  const [left] = useState(() => {
    const place = places.get(tab)
    return place?.listId === listId ? { y: place.y, rows: place.rows } : { y: 0, rows: 0 }
  })
  const restoring = useRef(left.y > 0)
  const [scrolled, setScrolled] = useState(false)
  const stopRestoring = () => {
    if (restoring.current) {
      restoring.current = false
      const top = list.current?.getScrollResponder()?.getNativeScrollRef()?.scrollTop ?? 0
      setScrolled(top > AT_TOP)
    }
  }
  // Another sort or filter was here since, so coming back to this one starts at the top.
  useLayoutEffect(() => {
    places.set(tab, { listId, ...left })
  }, [left, listId, places, tab])
  useImperativeHandle(toTop, () => () => {
    stopRestoring()
    scrollListToTop(list.current)
  })
  useLayoutEffect(() => {
    if (restoring.current) {
      list.current?.scrollToOffset({ offset: left.y, animated: false })
      if (!filling) {
        stopRestoring()
      }
    }
  }, [entries, filling, left])
  return {
    list,
    scrolled,
    restoring,
    stopRestoring,
    initialNumToRender: Math.max(FIRST_ROWS, left.rows),
    onScroll: ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (restoring.current) {
        return
      }
      const { contentOffset, contentSize, layoutMeasurement } = nativeEvent
      const y = contentOffset.y
      setScrolled(y > AT_TOP)
      const reach = (y + layoutMeasurement.height) / Math.max(1, contentSize.height)
      const rows = Math.ceil(Math.min(1, reach) * entries.length) + FIRST_ROWS
      places.set(tab, { listId, y, rows })
    }
  }
}
