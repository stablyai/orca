import type { AppState } from '@/store/types'
import { getAiVaultResumeWorkspaceExecutionHostId } from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { resolveAiVaultHostScopeDefaults } from '../scope/ai-vault-host-scope'
import { DEFAULT_AI_VAULT_SCOPE } from '../scope/ai-vault-scope-state'
import { deriveAiVaultScopeSessionPaths } from '../../../../../../shared/ai-vault/scanning/ai-vault-scope-paths'
import { deriveAiVaultWorkspaceScopeOwner } from '../../../../../../shared/ai-vault/session-display/ai-vault-workspace-scope-filter'
import { buildAiVaultProjectContext } from '../scope/ai-vault-session-projects'
import { selectAiVaultPanelWorkspace } from '../scope/ai-vault-panel-workspace'
import type { AiVaultSessionListRequest } from '@/lib/agent-session/history/ai-vault-session-list-request'
import { readAiVaultViewOptions } from '../scope/ai-vault-view-options-persistence'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { aiVaultSessionOwnerWorkspaces } from '../session-list/ai-vault-session-worktree'

/** Derive the active workspace request using the same store selectors as the panel hooks. */
export function resolveAiVaultPanelSessionListRequest(
  state: AppState,
  workspaceId: string
): AiVaultSessionListRequest {
  const { worktree, repo } = selectAiVaultPanelWorkspace(state, { worktreeId: workspaceId })
  const allWorktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state))
  const ownerWorkspaces = aiVaultSessionOwnerWorkspaces(
    allWorktrees,
    selectFolderWorkspaces(state),
    null
  )
  const projectHostSetupProjection = getProjectHostSetupProjectionFromState(state)
  const { activeProjectKey } = buildAiVaultProjectContext({
    repos: state.repos,
    worktrees: allWorktrees,
    projectHostSetupProjection,
    activeRepo: repo,
    activeWorktree: worktree,
    sessions: []
  })
  return {
    scopePaths: deriveAiVaultScopeSessionPaths(worktree, allWorktrees, {
      scope: DEFAULT_AI_VAULT_SCOPE,
      activeProjectKey,
      projectHostSetupProjection
    }),
    ...(DEFAULT_AI_VAULT_SCOPE === 'workspace'
      ? { scopeWorkspaceOwner: deriveAiVaultWorkspaceScopeOwner(worktree, ownerWorkspaces) }
      : {}),
    executionHostScope: resolveAiVaultHostScopeDefaults(
      getAiVaultResumeWorkspaceExecutionHostId(state, workspaceId),
      workspaceId
    ).defaultExecutionHostScope,
    sessionLimit: readAiVaultViewOptions().sessionLimit
  }
}
