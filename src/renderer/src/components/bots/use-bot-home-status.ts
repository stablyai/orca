// An agent's Home as its reader's status counts it: status rows of other people's chats and workers
// that reached this window are left out (`useBotOthersWorkScope`); the Home's own tabs stay as they are.
import { useAppStore } from '@/store'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import type { BotRef } from '@/lib/bot-hosts'
import { useWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'

/** The Home workspace's status; while another person's row is live there, the reader's own rows'. */
export function useBotHomeStatus(bot: BotRef, homeWorkspaceId: string): WorktreeStatus {
  const scope = useBotOthersWorkScope(bot)
  const status = useWorktreeActivityStatus(homeWorkspaceId)
  const scoped = useAppStore((state): WorktreeStatus | null => {
    const entries = selectLiveAgentStatusEntriesForWorktree(state, homeWorkspaceId)
    if (!entries.some((entry) => scope.hasPane(entry.paneKey))) {
      return null
    }
    const own = entries.filter((entry) => !scope.hasPane(entry.paneKey))
    return own.some((entry) => entry.state === 'blocked' || entry.state === 'waiting')
      ? 'permission'
      : own.some((entry) => entry.state === 'working')
        ? 'working'
        : 'active'
  })
  return scoped ?? status
}
