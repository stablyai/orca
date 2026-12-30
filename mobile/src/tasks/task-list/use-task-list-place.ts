import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { FlatList, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import type { TaskListEntry } from '../mobile-tasks-project-workspace-types'

// Within a row's height of the top, new rows above are in sight.
const AT_TOP = 40
// About a screen of rows.
const FIRST_ROWS = 10

/** Per tab, how far down its list was left and how many rows reach that far. */
export type TaskListPlaces = Map<string, { listId: string; y: number; rows: number }>
export type TaskListRef = RefObject<FlatList<TaskListEntry> | null>

const scrollTopOf = (list: TaskListRef): number =>
  list.current?.getScrollResponder()?.getNativeScrollRef()?.scrollTop ?? 0

/** Opens a tab's list where it was left, unless a search or filter has made it another list. */
export function useTaskListPlace(args: {
  places: TaskListPlaces
  tab: string
  listId: string
  list: TaskListRef
  entries: readonly TaskListEntry[]
  /** GitHub's kept rows are still to come; the other sources' rows alone can be too short. */
  filling: boolean
}) {
  const { places, tab, listId, list, entries, filling } = args
  const [left] = useState(() => {
    const place = places.get(tab)
    return place?.listId === listId ? place : { y: 0, rows: 0 }
  })
  const restoring = useRef(left.y > 0)
  const [scrolled, setScrolled] = useState(false)
  const stopRestoring = () => {
    if (restoring.current) {
      restoring.current = false
      setScrolled(scrollTopOf(list) > AT_TOP)
    }
  }
  useLayoutEffect(() => {
    if (restoring.current) {
      list.current?.scrollToOffset({ offset: left.y, animated: false })
      if (!filling) {
        stopRestoring()
      }
    }
  }, [entries, filling, left, list])
  return {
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
