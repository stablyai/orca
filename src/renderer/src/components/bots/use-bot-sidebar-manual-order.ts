import { useMemo } from 'react'
import { botSidebarManualSlots } from '../../../../shared/bots/bot-sidebar-manual-slots'
import { botSidebarPinKey } from '../../../../shared/bots/bot-sidebar-view'
import type { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'

type Entries = ReturnType<typeof getHostKeyedBotSidebarEntries>
export function useBotSidebarManualOrder(
  savedEntries: Entries,
  entries: Entries,
  pinnedBotIds?: string[]
) {
  const manual = useMemo(
    () =>
      botSidebarManualSlots(
        savedEntries.map((entry) => ({
          id: entry.id,
          sidebarOrder: (entry.kind === 'bot' ? entry.bot : entry.group).sidebarOrder,
          pinned:
            entry.kind === 'bot' && (pinnedBotIds?.includes(botSidebarPinKey(entry.bot)) ?? false)
        })),
        new Set(entries.map((entry) => entry.id))
      ),
    [savedEntries, entries, pinnedBotIds]
  )
  const dragEntries = useMemo(
    () => manual.ids.flatMap((id) => savedEntries.find((entry) => entry.id === id) ?? []),
    [manual, savedEntries]
  )
  const manualSlots = manual.slots
  return { dragEntries, manualSlots }
}
