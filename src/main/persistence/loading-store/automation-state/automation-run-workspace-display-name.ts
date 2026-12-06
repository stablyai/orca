import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { getWorktreePathBasenameFromId } from '../../../../shared/worktree/id'
import { normalizeAutomationRunWorkspaceDisplayName } from '../../scheduling-automations/automation-context-migration'

export function automationRunWorkspaceName(
  state: Pick<PersistedState, 'worktreeMeta'>,
  workspaceId: string | null | undefined
): string | null {
  if (!workspaceId) {
    return null
  }
  return normalizeAutomationRunWorkspaceDisplayName(
    state.worktreeMeta[workspaceId]?.displayName ?? getWorktreePathBasenameFromId(workspaceId)
  )
}
