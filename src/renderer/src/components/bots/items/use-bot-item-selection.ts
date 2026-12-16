import { useMemo, useState } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  BOT_ITEM_GROUP_IDS,
  type BotItemGroupId,
  type BotItemGroups
} from '../../../../../shared/bots/bot-item-groups'

type Checks = ReadonlyMap<string, BotItemGroupId>
type Selection = { selected: Checks; anchor: string | null }
const EMPTY: Selection = { selected: new Map(), anchor: null }

export type BotItemSelection = {
  selected: Checks
  selectedItems: BotItem[]
  select: (id: BotItemGroupId, uid: string, on: boolean, range: readonly string[]) => void
  clear: () => void
  hide: (id: BotItemGroupId) => void
}

export function useBotItemSelection(groups: BotItemGroups): BotItemSelection {
  const [{ selected, anchor }, setSelection] = useState(EMPTY)
  const selectedItems = useMemo(
    () =>
      selected.size
        ? BOT_ITEM_GROUP_IDS.flatMap((id) =>
            groups[id].filter((item) => selected.get(item.uid) === id)
          )
        : [],
    [groups, selected]
  )
  // A filter or live move to another group must retire missing checks before the remaining rows paint.
  if (selectedItems.length < selected.size) {
    const kept = new Map(selectedItems.map((item) => [item.uid, selected.get(item.uid)!] as const))
    setSelection({ selected: kept, anchor: null })
  }
  const clear = useLatestHandler(() => setSelection(EMPTY))
  const hide = useLatestHandler((id: BotItemGroupId) => {
    const kept = new Map([...selected].filter(([, group]) => group !== id))
    if (kept.size !== selected.size) {
      setSelection({ selected: kept, anchor: null })
    }
  })
  const select = useLatestHandler(
    (id: BotItemGroupId, uid: string, on: boolean, range: readonly string[]) => {
      const from = anchor ? range.indexOf(anchor) : -1
      const to = range.indexOf(uid)
      const rows =
        from !== -1 && to !== -1 ? range.slice(Math.min(from, to), Math.max(from, to) + 1) : [uid]
      const next = new Map(selected)
      for (const row of rows) {
        if (on) {
          next.set(row, id)
        } else {
          next.delete(row)
        }
      }
      setSelection(next.size ? { selected: next, anchor: on ? uid : null } : EMPTY)
    }
  )
  return { selected, selectedItems, select, clear, hide }
}

/** Ranges stay inside the shown group, including its offscreen rows. Needs you has its own cap and never windows. */
export function useSelectBotItem(
  selection: BotItemSelection,
  id: BotItemGroupId,
  section: React.RefObject<HTMLElement | null>,
  shown: readonly BotItem[]
): (item: BotItem, on: boolean, range: boolean) => void {
  return useLatestHandler((item: BotItem, on: boolean, range: boolean) => {
    const group = !range
      ? []
      : id !== 'needs_you'
        ? shown.map((row) => row.uid)
        : [...(section.current?.querySelectorAll<HTMLElement>('[data-bot-item-uid]') ?? [])]
            .filter((row) => !row.closest('[hidden]'))
            .map((row) => row.dataset.botItemUid!)
    selection.select(id, item.uid, on, group)
  })
}
