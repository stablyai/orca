import { useAppStore } from '@/store/index'
import { selectFolderWorkspaceOnHost } from '@/store/folder-workspaces/folder-workspace-record-index'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { Translate } from '@/i18n/use-translate'
import type { CodexSessionResumeOwner } from '../../../../../../shared/agent-session/lifecycle/codex-session-resume-ownership'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

export function codexSessionResumeOwnerLabel(owner: CodexSessionResumeOwner, t: Translate): string {
  const state = useAppStore.getState()
  const host = parseExecutionHostId(owner.executionHostId)
  const label = host ? selectExecutionHostDisplayLabel(state, host.id, { t }) : null
  const fallbackId =
    host?.kind === 'runtime' ? host.environmentId : host?.kind === 'ssh' ? host.targetId : null
  const hostLabel =
    label && label !== fallbackId && label !== owner.executionHostId
      ? label
      : t('agentSessionResume.codex.remoteComputer', 'Remote computer')
  if (!host || !owner.workspaceId) {
    return hostLabel
  }
  const scope = parseWorkspaceKey(owner.workspaceId)
  const workspaceId = scope?.type === 'worktree' ? scope.worktreeId : owner.workspaceId
  const workspace =
    scope?.type === 'folder'
      ? selectFolderWorkspaceOnHost(state, scope.folderWorkspaceId, host.id)?.name
      : getKnownExecutionHostIdForWorktree(state, workspaceId) === host.id
        ? state.getKnownWorktreeById(workspaceId)?.displayName
        : undefined
  return workspace?.trim() ? `${hostLabel} · ${workspace.trim()}` : hostLabel
}
