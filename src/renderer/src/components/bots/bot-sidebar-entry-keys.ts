import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import {
  getBotSidebarEntries,
  type BotSidebarEntry
} from '../../../../shared/bots/bot-sidebar-entries'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

/** A row's key across hosts: ids are random per host, so the same id on two hosts is two rows. */
export function botSidebarEntryKey(owner: { hostId: ExecutionHostId; id: string }): string {
  return `${owner.hostId}/${owner.id}`
}

/** A group's members by row key: its own host's bots as the room saved them, then paired computers'. */
export function botGroupMemberEntryKeys(
  group: Pick<BotGroup, 'hostId' | 'members' | 'remoteMembers'>
): string[] {
  return [
    ...group.members.map((member) =>
      botSidebarEntryKey({ hostId: group.hostId, id: member.botId })
    ),
    ...(group.remoteMembers ?? []).map((member) =>
      botSidebarEntryKey({
        hostId: toRuntimeExecutionHostId(member.environmentId),
        id: member.botId
      })
    )
  ]
}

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
