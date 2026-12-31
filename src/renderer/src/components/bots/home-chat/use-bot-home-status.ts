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
  type WorktreeActivityInputs
} from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { selectWorktreeAgentActivitySummary } from '@/store/slices/agent-status/projection/worktree-agent-activity-summary'
import { readersWorktreeStatus } from '#shared/bots/sharing/bot-others-work'
import { rankBotHomeStatus } from '#shared/bots/sidebar/bot-row-status'
import { selectLiveAgentStatusEntriesForWorktree } from '@/lib/workspace/activity/worktree-agent-row-selectors'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import { rankBotFeedHomeStatus, useBotHomeFeedAgentStatusEntries } from './bot-feed-home-status'

/** Bot home status from its local workspace, where live work outranks a prior failure in another chat. */
export function selectBotWorkspaceActivityStatus(
  state: WorktreeActivityInputs,
  homeWorkspaceId: string
): WorktreeStatus {
  return rankBotHomeStatus(
    selectWorktreeTitleActivityStatus(state, homeWorkspaceId),
    selectWorktreeAgentActivitySummary(state, homeWorkspaceId)
  )
}

export function useBotWorkspaceActivityStatus(homeWorkspaceId: string): WorktreeStatus {
  return useAppStore((state) => selectBotWorkspaceActivityStatus(state, homeWorkspaceId))
}

/** The Home workspace's status; while another person's row is live there, the reader's own rows'. */
export function useBotHomeStatus(
  bot: BotRef,
  homeWorkspaceId: string,
  options?: { readonly skipHostReads?: boolean }
): WorktreeStatus {
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const ownedHere = isWorkspaceOwnedByThisWindow(homeWorkspaceId, bot.hostId, ownershipSnapshot)
  const scope = useBotOthersWorkScope(options?.skipHostReads || !ownedHere ? null : bot)
  const status = useBotWorkspaceActivityStatus(homeWorkspaceId)
  const feedEntries = useBotHomeFeedAgentStatusEntries(bot, homeWorkspaceId, !ownedHere)
  const localEntries = useAppStore((state) =>
    selectLiveAgentStatusEntriesForWorktree(state, homeWorkspaceId)
  )
  const titleStatus = useAppStore((state) =>
    selectWorktreeTitleActivityStatus(state, homeWorkspaceId)
  )
  // Ranked for bot rows over terminal titles, from the reader's rows alone.
  if (ownedHere) {
    return readersWorktreeStatus(localEntries, scope, titleStatus) ?? status
  }
  return rankBotFeedHomeStatus(localEntries, feedEntries, scope, status, titleStatus)
}
