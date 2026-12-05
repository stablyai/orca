import type { BotSidebarEntryActivity } from '../../../src/shared/bots/bot-sidebar-view'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { hostBotListingAsleep } from './mobile-bot-row-line'

export const hostBotListingActivityAt = (rows: readonly Worktree[]): number =>
  Math.max(0, ...rows.map((row) => row.lastActivityAt ?? 0).filter(Number.isFinite))

export function hostBotListingEntryActivity(
  offline: string | undefined,
  preview: Parameters<typeof hostBotListingAsleep>[1] & { attention?: boolean },
  line: Parameters<typeof hostBotListingAsleep>[2],
  rows: Parameters<typeof hostBotListingAsleep>[3],
  asking: boolean,
  status: string,
  latestChat: number,
  activityRows: readonly Worktree[]
): BotSidebarEntryActivity {
  return {
    asleep: hostBotListingAsleep(offline, preview, line, rows),
    needsYou: !offline && (preview.attention || asking),
    working: !offline && status === 'working',
    activityAt: Math.max(latestChat, hostBotListingActivityAt(activityRows))
  }
}
