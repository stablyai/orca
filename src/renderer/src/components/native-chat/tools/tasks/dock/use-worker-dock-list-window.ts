import { useCallback, useMemo, type RefObject } from 'react'
import { defaultRangeExtractor } from '@tanstack/react-virtual'
import { useNativeChatToolRunWindow } from '../../runs/use-native-chat-tool-run-window'
import { WORKER_DOCK_ROW } from './use-worker-dock-card-budget'

/** Above this many rows the card's list is windowed. */
const SMALL_LIST_ROWS = 30

/** The open card's one list, windowed above 30 rows: this chat's own rows, then the chats it handed
 *  work to (Other chats), in one index order. The focused row stays drawn wherever it is. */
export function useWorkerDockListWindow<Row extends { id: string }, Other extends { id: string }>({
  items,
  elsewhere,
  focused,
  viewport,
  visible,
  mounted
}: {
  items: readonly Row[]
  elsewhere: readonly Other[]
  /** The row holding focus, by its list id. */
  focused: string | null
  viewport: RefObject<HTMLDivElement | null>
  visible: boolean
  /** The panel is drawn: closed, nothing is windowed. */
  mounted: boolean
}) {
  const listItems = useMemo<readonly (Row | Other)[]>(
    () => (elsewhere.length ? [...items, ...elsewhere] : items),
    [items, elsewhere]
  )
  const activeIndex = useMemo(
    () => listItems.findIndex((row) => row.id === focused),
    [listItems, focused]
  )
  const rowKeys = useMemo(() => listItems.map((item) => ({ key: item.id })), [listItems])
  const estimateSize = useCallback(() => WORKER_DOCK_ROW, [])
  const extractRange = useCallback(
    (range: Parameters<typeof defaultRangeExtractor>[0]) => {
      const indices = defaultRangeExtractor(range)
      return activeIndex >= 0 && !indices.includes(activeIndex)
        ? [...indices, activeIndex].sort((a, b) => a - b)
        : indices
    },
    [activeIndex]
  )
  const smallList = listItems.length <= SMALL_LIST_ROWS
  const rowWindow = useNativeChatToolRunWindow({
    rows: rowKeys,
    getScrollElement: () => viewport.current,
    isVisible: visible,
    drawsEveryRow: smallList,
    estimateSize,
    rangeExtractor: extractRange,
    enabled: mounted && !smallList,
    // A row flips between one and two lines as its state or note changes.
    anchorsAboveView: true
  })
  return { listItems, rowWindow }
}
