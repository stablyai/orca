import { useMemo } from 'react'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { useBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import { mapAgentStatusStateToVisualStatus } from '@/lib/agent-status/aggregation/worktree-agent-status'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { spaceIdOfProject, type SpaceLayout } from '@/lib/spaces/space-layout'

/** Spaces with an agent that needs an answer, which the list on screen may not show. */
export function useWaitingSpaces(layout: SpaceLayout): ReadonlySet<string> {
  // Bots list these, and Bots show in every Space.
  const listedByBots = useBotHiddenWorktreeIdentities()
  const ids = useAppStoreFields(
    [
      'agentStatusByPaneKey',
      'repos',
      'projectGroups',
      'settings',
      'worktreesByRepo',
      'folderWorkspaces',
      'detectedWorktreesByRepo',
      'floatingWorkspacePath',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId'
    ],
    (state) => {
      const waiting = new Set<string>()
      for (const entry of state.agentStatusByPaneKey.values()) {
        if (!entry.worktreeId || mapAgentStatusStateToVisualStatus(entry.state) !== 'permission') {
          continue
        }
        const workspace = selectKnownWorktreeById(state, entry.worktreeId)
        if (
          workspace &&
          !workspace.isArchived &&
          !listedByBots.has(getWorktreeHostIdentity(workspace)) &&
          state.repos.some((repo) => repo.id === workspace.repoId)
        ) {
          waiting.add(spaceIdOfProject(layout, workspace.repoId))
        }
      }
      // A string keeps the result stable while the same Spaces wait.
      return [...waiting].sort().join('\n')
    }
  )
  return useMemo(() => new Set(ids ? ids.split('\n') : []), [ids])
}
