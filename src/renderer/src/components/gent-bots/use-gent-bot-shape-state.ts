import type { AvatarState } from 'open-bot-avatar'
import { useWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { gentShapeState } from './gent-bot-shapes'

/** What a bot's shape acts out, from its Home's status; reads the agent rows only for a shape bot. */
export function useGentBotShapeState(
  workspaceId: string,
  { shape, unread, quiet }: { shape: boolean; unread: boolean; quiet: boolean }
): AvatarState {
  const status = useWorktreeActivityStatus(workspaceId)
  const rows = useWorktreeAgentRows(workspaceId, shape)
  const toolRunning = rows.some((row) => row.state === 'working' && Boolean(row.entry.toolName))
  return quiet ? 'idle' : gentShapeState(status, { toolRunning, unread })
}
