import { useMemo, useState } from 'react'
import type { NativeChatRailItem } from './native-chat-message-rail-items'
import { filterNativeChatRailItems } from './native-chat-rail-filter'

type OpenList = {
  openerId: string
  query: string
  selectedId: string
  keyboard: boolean
  /** Opened by a resting pointer, and gone with it unless the person clicks into it. */
  hover: boolean
}

/** The searchable list of the rail's messages: what it is open with, its matches, and its choice. */
export function useNativeChatRailList(items: readonly NativeChatRailItem[]) {
  const [search, setSearch] = useState<OpenList | null>(null)
  const query = search?.query.trim() ?? ''
  const matches = useMemo(
    () => (query ? filterNativeChatRailItems(items, query) : null),
    [items, query]
  )
  const results = useMemo(() => matches?.map(({ item }) => item) ?? items, [items, matches])
  const positions = useMemo(() => new Map(items.map((item, index) => [item.id, index])), [items])
  const resultIndex = useMemo(() => {
    if (!search || !results.length) {
      return -1
    }
    const from = positions.get(search.selectedId) ?? 0
    if (!matches) {
      return from
    }
    // Keep the reader near the prompt that opened search as the matches narrow.
    const next = results.findIndex((item) => positions.get(item.id)! >= from)
    return next === -1 ? results.length - 1 : next
  }, [search, positions, results, matches])
  // A list that is open already keeps its place.
  const openList = (id: string, keyboard: boolean, hover: boolean): void =>
    setSearch((current) => ({
      ...(current ?? { openerId: id, query: '', selectedId: id }),
      keyboard,
      hover
    }))
  return {
    search,
    setSearch,
    openList,
    openerId: search?.openerId ?? null,
    matches,
    results,
    positions,
    resultIndex,
    resultId: results[resultIndex]?.id ?? null
  }
}
