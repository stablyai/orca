import { toast } from 'sonner'
import {
  buildFolderWorkspaceStartupPayload,
  buildFolderWorkspaceHostStartupPayload
} from './folder-workspace-startup-payload'
import { reviewSetupTrustMismatch } from '@/store/slices/worktrees/create/created-worktree-setup-trust'
import { projectGroupHookTrustKey } from '../../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { claimCreatedWorkspaceInCurrentWindow } from '@/lib/workspace/ownership/claim-created-in-window'
import { isSecondarySidebarWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  resolveFolderWorkspaceName,
  toFolderWorkspaceLinkedTask
} from './folder-workspace-source-selection'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import type { SubmitFolderWorkspaceCreateParams } from './folder-workspace-composer-submit-input'
import { planFolderWorkspaceLaunch } from './folder-workspace-launch-planning'
import { openCreatedFolderWorkspace } from './folder-workspace-opening'

export async function submitFolderWorkspaceCreate(
  params: SubmitFolderWorkspaceCreateParams
): Promise<boolean> {
  const {
    projectGroup,
    setupSupported = false,
    name,
    linkedWorkItem,
    linkedTaskSourceContext,
    note,
    quickAgent,
    launchSource = 'sidebar',
    runtimeEnvironmentId = null
  } = params
  const workspaceName = resolveFolderWorkspaceName({
    projectGroup,
    name,
    lastAutoName: params.lastAutoName,
    linkedWorkItem
  })
  const launch = await planFolderWorkspaceLaunch(
    params.noteIsPrompt ? { ...params, linkedWorkItem: null } : params
  )
  const { agentArgs, sessionOptions } = launch
  // Show pending rename only when the submitted prompt can produce a naming message.
  const pendingFirstAgentMessageRename =
    params.autoRenameBranchFromWork === true &&
    !name.trim() &&
    !linkedWorkItem &&
    Boolean(quickAgent) &&
    note.trim().length > 0

  const result = await params.createFolderWorkspace({
    ...(setupSupported ? params.setupApproval : {}),
    ...(setupSupported && launch.chatPlan ? { agentLaunchMode: 'structured' as const } : {}),
    ...(launch.hostStartsTerminal
      ? buildFolderWorkspaceHostStartupPayload({
          quickAgent,
          note,
          launchDraftPrompt: launch.draftPrompt,
          agentArgs,
          sessionOptions,
          launchSource
        })
      : {}),
    projectGroupId: projectGroup.id,
    name: workspaceName,
    // Retain the SSH target even when another host owns the focused runtime.
    connectionId: projectGroup.connectionId ?? null,
    linkedTask: toFolderWorkspaceLinkedTask(linkedWorkItem),
    ...(linkedTaskSourceContext ? { linkedTaskSourceContext } : {}),
    ...(quickAgent ? { createdWithAgent: quickAgent } : {}),
    ...(pendingFirstAgentMessageRename ? { pendingFirstAgentMessageRename: true } : {})
  })
  if (!result) {
    return false
  }
  const workspace = result.folderWorkspace
  if (isSecondarySidebarWindow()) {
    await claimCreatedWorkspaceInCurrentWindow({
      hostId: getRepoExecutionHostId(projectGroup),
      workspaceKey: folderWorkspaceKey(workspace.id)
    })
  }
  reviewSetupTrustMismatch(
    useAppStore.getState,
    projectGroupHookTrustKey(projectGroup),
    getRepoExecutionHostId(projectGroup),
    { ...result, worktree: folderWorkspaceToWorktree(workspace) },
    runtimeEnvironmentId
      ? { kind: 'environment', environmentId: runtimeEnvironmentId }
      : { kind: 'local' }
  )
  if (params.comment) {
    // It must not delay the workspace, and a failed save is logged where it happens.
    void useAppStore
      .getState()
      .updateFolderWorkspace(
        workspace.id,
        { comment: params.comment },
        { executionHostId: getRepoExecutionHostId(projectGroup) }
      )
  }
  const cancelled = params.isCancelled?.() ?? false

  const startup = buildFolderWorkspaceStartupPayload({
    quickAgent,
    startupPlan: launch.startupPlan,
    launchInputs: params.launchInputs,
    requestedAgentArgs: params.agentArgs,
    sessionOptions,
    launchDraftPrompt: launch.draftPrompt,
    note,
    launchSource
  })
  if (result.warning) {
    toast.warning(result.warning)
  }
  params.onOpenChange(false)
  try {
    openCreatedFolderWorkspace({
      created: result,
      launch: cancelled ? null : launch,
      startup,
      quickAgent,
      runtimeEnvironmentId
    })
  } catch (error) {
    // Creation succeeded; a transient activation failure must not keep its completed modal open.
    console.error('Failed to activate folder workspace after create:', error)
  }
  return true
}
