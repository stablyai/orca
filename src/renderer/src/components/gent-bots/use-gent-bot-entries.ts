import { useMemo } from 'react'
import { useBotHomeWorkspaces, useBots } from '@/lib/bot-catalog'
import {
  botSidebarEntryKey,
  getHostKeyedBotSidebarEntries
} from '@/components/bots/bot-sidebar-entry-keys'
import {
  useBotHomeWorkers,
  useBotSidebarArrangement
} from '@/components/bots/use-bot-sidebar-arrangement'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { useGentLeadBotKey, useGentSelectedBotKey } from './gent-bots-state'

export type GentBotEntry = { key: string; bot: Bot; home: FolderWorkspace }

const NO_GROUPS: readonly never[] = []

/** Every bot with its home, in the order the sidebar's Bots options set; group rooms stay in the sidebar. */
export function useGentBotEntries(): GentBotEntry[] {
  const bots = useBots()
  const homes = useBotHomeWorkspaces(bots, NO_GROUPS)
  const saved = useMemo(() => getHostKeyedBotSidebarEntries(bots, [], homes), [bots, homes])
  const savedHomes = useMemo(() => saved.map((entry) => entry.home), [saved])
  const arranged = useBotSidebarArrangement(saved, useBotHomeWorkers(savedHomes))
  return useMemo(
    () =>
      arranged.flatMap((entry) =>
        entry.kind === 'bot'
          ? [{ key: botSidebarEntryKey(entry.bot), bot: entry.bot, home: entry.home }]
          : []
      ),
    [arranged]
  )
}

/** The bot on screen (the saved one, else the lead) and the lead (the saved one, else the oldest,
 *  so a new bot never takes the card by sorting first). */
export function useGentBotPicks(entries: readonly GentBotEntry[]): {
  selected: GentBotEntry | null
  lead: GentBotEntry | null
} {
  const selectedKey = useGentSelectedBotKey()
  const leadKey = useGentLeadBotKey()
  const lead =
    entries.find((entry) => entry.key === leadKey) ??
    entries.reduce<GentBotEntry | null>(
      (oldest, entry) => (oldest && oldest.bot.createdAt <= entry.bot.createdAt ? oldest : entry),
      null
    )
  const selected = entries.find((entry) => entry.key === selectedKey) ?? lead
  return { selected, lead }
}
