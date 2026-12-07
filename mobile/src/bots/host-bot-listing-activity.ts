import type { BotSidebarEntryActivity } from '../../../src/shared/bots/bot-sidebar-view'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { hostBotActivity } from './host-bot-activity'
import { foldBotStatus } from '../../../src/shared/bots/bot-row-status'

export type HostBotListingEntryActivity = BotSidebarEntryActivity & { working: boolean }

export function mobileAgentActivity(
  activity: HostBotListingEntryActivity
): BotSidebarEntryActivity {
  const signal = activity.signal === 'attention' ? 'attention' : activity.working ? 'working' : null
  return { ...activity, signal }
}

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
): HostBotListingEntryActivity {
  return {
    ...hostBotActivity(asking ? { ...preview, attention: true } : preview, line, offline, rows),
    activityAt: Math.max(latestChat, hostBotListingActivityAt(activityRows)),
    working: !offline && foldBotStatus(preview.status, preview.paused) === 'working'
  }
}
