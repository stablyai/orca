import type { BotSidebarEntryActivity } from '../../../src/shared/bots/bot-sidebar-view'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { hostBotActivity } from './host-bot-activity'

export const hostBotListingActivityAt = (rows: readonly Worktree[]): number =>
  Math.max(0, ...rows.map((row) => row.lastActivityAt ?? 0).filter(Number.isFinite))

export function hostBotListingEntryActivity(
  offline: string | undefined,
  preview: Parameters<typeof hostBotActivity>[0],
  line: Parameters<typeof hostBotActivity>[1],
  rows: Parameters<typeof hostBotActivity>[3],
  asking: boolean,
  latestChat: number,
  activityRows: readonly Worktree[]
): BotSidebarEntryActivity {
  return {
    ...hostBotActivity(asking ? { ...preview, attention: true } : preview, line, offline, rows),
    activityAt: Math.max(latestChat, hostBotListingActivityAt(activityRows))
  }
}
