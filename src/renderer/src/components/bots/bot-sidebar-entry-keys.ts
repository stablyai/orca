import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  getBotSidebarEntries,
  type BotSidebarEntry
} from '../../../../shared/bots/bot-sidebar-entries'
import { botSidebarEntryKey } from '../../../../shared/bots/bot-sidebar-entry-key'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'

export {
  botGroupMemberEntryKeys,
  botSidebarEntryKey
} from '../../../../shared/bots/bot-sidebar-entry-key'

/** The Bots section's entries with `id` keyed by host and id, for ordering, drag and Cmd+J. */
export function getHostKeyedBotSidebarEntries(
  bots: readonly Bot[],
  groups: readonly BotGroup[],
  workspaces: readonly FolderWorkspace[]
): BotSidebarEntry<Bot, BotGroup, FolderWorkspace>[] {
  return getBotSidebarEntries(bots, groups, workspaces).map((entry) => ({
    ...entry,
    id: botSidebarEntryKey(entry.kind === 'bot' ? entry.bot : entry.group)
  }))
}
