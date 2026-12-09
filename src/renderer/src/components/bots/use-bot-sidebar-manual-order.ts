import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { useMemo } from 'react'
import {
  botSidebarDropWrites,
  botSidebarManualSlots
} from '../../../../shared/bots/bot-sidebar-manual-slots'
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
  const t = useTranslate()
  const commitDrop = (
    updates: readonly { groupId: string; tabOrder: number }[],
    commitOrder: (id: string, rank: number) => void
  ): void => {
    const writes = botSidebarDropWrites(manual, updates)
    if (
      writes.some(({ id }) => {
        const entry = savedEntries.find((row) => row.id === id)!
        return readBotHostState((entry.kind === 'bot' ? entry.bot : entry.group).hostId) !== 'live'
      })
    ) {
      toast.error(t('bots.row.disconnected', 'Disconnected'))
      return
    }
    for (const write of writes) {
      commitOrder(write.id, write.sidebarOrder)
    }
  }
  const dragItemById = useMemo(
    () =>
      new Map(
        manual.ids.map((id, index) => [
          id,
          {
            parentGroupId: null,
            tabOrder: manual.tabOrders[index]!
          }
        ])
      ),
    [manual]
  )
  return { dragEntries, dragItemById, commitDrop }
}
