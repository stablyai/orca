import { toast } from 'sonner'
import {
  buildFolderWorkspaceStartupPayload,
  buildFolderWorkspaceHostStartupPayload
} from './folder-workspace-startup-payload'
import { reviewSetupTrustMismatch } from '@/store/slices/worktrees/create/created-worktree-setup-trust'
import { projectGroupHookTrustKey } from '../../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { claimCreatedWorkspaceInCurrentWindow } from '@/lib/workspace/ownership/claim-created-in-window'
import {
  isSecondarySidebarWindow,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  resolveFolderWorkspaceName,
  toFolderWorkspaceLinkedTask
} from './folder-workspace-source-selection'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { useAppStore } from '@/store/index'
import type { SubmitFolderWorkspaceCreateParams } from './folder-workspace-composer-submit-input'
import {
  planFolderWorkspaceLaunch,
  readFolderWorkspaceLaunchTarget,
  requestFolderWorkspaceLaunchPreferences
} from './folder-workspace-launch-planning'
import {
  openCreatedFolderWorkspace,
  startCreatedFolderWorkspaceInBackground
} from './folder-workspace-opening'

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
  const launchParams = params.noteIsPrompt ? { ...params, linkedWorkItem: null } : params
  const launchTarget = readFolderWorkspaceLaunchTarget(launchParams)
  const preferencesRequest = requestFolderWorkspaceLaunchPreferences(launchParams)
  const preferences = preferencesRequest && (await preferencesRequest)
  // Only the host's answer may be awaited: a later wait would create from an outdated plan.
  const launch = planFolderWorkspaceLaunch(launchParams, launchTarget, preferences)
  // Planning can wait for a paired host's settings, and creating also runs setup.
  if (params.isCancelled?.()) {
    throw new DOMException('Folder workspace create cancelled', 'AbortError')
  }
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
    ...(quickAgent && isTuiAgent(quickAgent) ? { createdWithAgent: quickAgent } : {}),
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
  const opening = {
    created: result,
    launch: cancelled ? null : launch,
    startup,
    quickAgent,
    runtimeEnvironmentId
  }
  // Another window's workspace can only be opened, which goes to that window.
  const startsBehind =
    params.isInFront?.() === false &&
    isWorkspaceOwnedByThisWindow(
      folderWorkspaceKey(workspace.id),
      getRepoExecutionHostId(projectGroup)
    )
  const { onSending } = params
  if (onSending) {
    onSending()
  } else {
    params.onOpenChange(false)
  }
  let arrived = false
  try {
    const arrival = startsBehind
      ? startCreatedFolderWorkspaceInBackground(opening, projectGroup)
      : openCreatedFolderWorkspace(opening)
    // Cancelled, the folder opened without its agent, so nothing has the task.
    arrived = onSending !== undefined && (await arrival) && !cancelled
  } catch (error) {
    // Creation succeeded; a transient activation failure must not keep its completed modal open.
    console.error('Failed to activate folder workspace after create:', error)
  }
  if (onSending) {
    if (arrived) {
      params.onOpenChange(false)
    } else {
      params.onUnsent?.()
    }
  }
  return true
}
