import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useDetectedAgents, type AgentDetectionTarget } from './useDetectedAgents'

/** Starts detection for an agent Home's workspace. It shares the active group's observation set, which
 *  outlives remounts, so a remote host is re-scanned at most once, not on every visit to the Home. */
export function useAgentHomeDetection(
  workspaceId: string,
  target: AgentDetectionTarget | undefined
): void {
  const groupId = useAppStoreEntry('activeGroupIdByWorktree', workspaceId)
  // Without a group there is no stable observation set, so a remote host would be re-scanned per visit.
  useDetectedAgents(
    groupId ? target : undefined,
    'enabled',
    groupId ? { worktreeId: workspaceId, groupId } : undefined
  )
}
