// An agent's Home as its reader's status counts it: status rows of other people's chats and workers
// that reached this window are left out (`useBotOthersWorkScope`); the Home's own tabs stay as they are.
import { useAppStore } from '@/store'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import type { BotRef } from '@/lib/bot-hosts'
import {
  selectWorktreeTitleActivityStatus,
  useWorktreeActivityStatus
} from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { readersWorktreeStatus } from '../../../../shared/bots/bot-others-work'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'

/** The Home workspace's status; while another person's row is live there, the reader's own rows'. */
export function useBotHomeStatus(bot: BotRef, homeWorkspaceId: string): WorktreeStatus {
  const scope = useBotOthersWorkScope(bot)
  const status = useWorktreeActivityStatus(homeWorkspaceId)
  // Ranked as the workspace's own status is, over its terminal titles, from the reader's rows alone.
  const scoped = useAppStore((state) =>
    readersWorktreeStatus(
      selectLiveAgentStatusEntriesForWorktree(state, homeWorkspaceId),
      scope,
      selectWorktreeTitleActivityStatus(state, homeWorkspaceId),
      getAgentStatusEpochNow(state.agentStatusEpoch)
    )
  )
  return scoped ?? status
}
