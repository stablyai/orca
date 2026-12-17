import {
  DEFAULT_BOT_SIDEBAR_VIEW,
  type BotSidebarEntryActivity,
  type BotSidebarSortBy
} from '../../../src/shared/bots/bot-sidebar-view'
import type { WorkspaceSortBy } from '../../../src/shared/workspace-view/workspace-view-options'
import type { Worktree } from '../worktree/workspace-list/workspace-list-types'
import { hostBotActivity } from './host-bot-activity'
import type { HostBotListing } from './host-bot-listing'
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

export function hostBotSortBy(
  local: HostBotListing | undefined,
  sortBy: WorkspaceSortBy | undefined
): BotSidebarSortBy {
  // Project has no meaning for a bot or room, so keep the computer's Bots sort in that mode.
  return sortBy && sortBy !== 'repo'
    ? sortBy
    : (local?.kind === 'listed' ? local.view : DEFAULT_BOT_SIDEBAR_VIEW).sortBy
}
