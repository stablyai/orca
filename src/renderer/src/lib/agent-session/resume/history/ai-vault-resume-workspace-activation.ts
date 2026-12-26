import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

export function activateAiVaultResumeWorkspace(
  workspaceId: string,
  executionHostId?: ExecutionHostId
): boolean {
  // The host answered after the Resume click.
  noteUserWorkspaceSwitch(workspaceId)
  return (
    activateAndRevealWorkspace(workspaceId, executionHostId ? { executionHostId } : undefined) !==
    false
  )
}
