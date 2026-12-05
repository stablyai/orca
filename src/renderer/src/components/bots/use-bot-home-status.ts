// An agent's Home as its reader's status counts it: status rows of other people's chats and workers
// that reached this window are left out (`useBotOthersWorkScope`); the Home's own tabs stay as they are.
import { useAppStore } from '@/store'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import type { BotRef } from '@/lib/bot-hosts'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  selectWorktreeTitleActivityStatus,
  useWorktreeActivityStatus
} from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { readersWorktreeStatus } from '../../../../shared/bots/bot-others-work'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { rankBotFeedHomeStatus, useBotHomeFeedAgentStatusEntries } from './bot-feed-home-status'

/** The Home workspace's status; while another person's row is live there, the reader's own rows'. */
export function useBotHomeStatus(
  bot: BotRef,
  homeWorkspaceId: string,
  options?: { readonly skipHostReads?: boolean }
): WorktreeStatus {
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const ownedHere = isWorkspaceOwnedByThisWindow(homeWorkspaceId, bot.hostId, ownershipSnapshot)
  const scope = useBotOthersWorkScope(options?.skipHostReads || !ownedHere ? null : bot)
  const status = useWorktreeActivityStatus(homeWorkspaceId)
  const feedEntries = useBotHomeFeedAgentStatusEntries(bot, homeWorkspaceId, !ownedHere)
  const localEntries = useAppStore((state) =>
    selectLiveAgentStatusEntriesForWorktree(state, homeWorkspaceId)
  )
  const titleStatus = useAppStore((state) =>
    selectWorktreeTitleActivityStatus(state, homeWorkspaceId)
  )
  // Ranked as the workspace's own status is, over its terminal titles, from the reader's rows alone.
  if (ownedHere) {
    return readersWorktreeStatus(localEntries, scope, titleStatus) ?? status
  }
  return rankBotFeedHomeStatus(localEntries, feedEntries, scope, status, titleStatus)
}
