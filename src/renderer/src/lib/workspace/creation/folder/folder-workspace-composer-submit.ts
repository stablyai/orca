import { useUnsentFolderPrompts } from '@/components/sidebar/workspace-creation/folder/unsent-folder-prompts'
import { revealFolderAfterStartupRefusal } from '@/components/sidebar/workspace-creation/folder/reveal-folder-after-startup-refusal'
import { toast } from 'sonner'
import {
  buildFolderWorkspaceStartupPayload,
  buildFolderWorkspaceHostStartupPayload
} from './folder-workspace-startup-payload'
import { reviewFolderSetupTrustMismatch } from '@/store/slices/worktrees/create/created-worktree-setup-trust'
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
import { appStoreActions } from '@/store/actions'
import type { FolderWorkspaceStartupRefusal } from '@/store/repos/repo-state'
import { useAppStore } from '@/store/index'
import type { SubmitFolderWorkspaceCreateParams } from './folder-workspace-composer-submit-input'
import { planFolderWorkspaceLaunch } from './folder-workspace-launch-planning'
import {
  openCreatedFolderWorkspace,
  startCreatedFolderWorkspaceInBackground
} from './folder-workspace-opening'

export async function submitFolderWorkspaceCreate(
  params: SubmitFolderWorkspaceCreateParams
): Promise<'created' | 'created-not-revealed' | 'creation-failed'> {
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
    return 'creation-failed'
  }
  reviewFolderSetupTrustMismatch(useAppStore.getState, projectGroup, result, runtimeEnvironmentId)
  const workspaceId =
    'createdFolderWorkspaceId' in result
      ? result.createdFolderWorkspaceId
      : result.folderWorkspace.id
  const hostId = getRepoExecutionHostId(projectGroup)
  if (isSecondarySidebarWindow()) {
    await claimCreatedWorkspaceInCurrentWindow({
      hostId,
      workspaceKey: folderWorkspaceKey(workspaceId)
    })
  }
  if (params.comment) {
    void appStoreActions.updateFolderWorkspace(
      workspaceId,
      { comment: params.comment },
      { executionHostId: hostId }
    )
  }
  if ('createdFolderWorkspaceId' in result) {
    return handleStartupRefusal(params, result)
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
    isWorkspaceOwnedByThisWindow(folderWorkspaceKey(workspaceId), hostId)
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
  return 'created'
}

function handleStartupRefusal(
  params: SubmitFolderWorkspaceCreateParams,
  result: FolderWorkspaceStartupRefusal
): 'created' | 'created-not-revealed' {
  const { onSending, onUnsent, note, runtimeEnvironmentId = null } = params
  if (onSending && onUnsent) {
    const inFront = params.isInFront?.() !== false
    onSending()
    onUnsent()
    if (!inFront) {
      toast.warning(result.warning)
      return 'created-not-revealed'
    }
    return revealFolderAfterStartupRefusal(result, runtimeEnvironmentId)
  }
  if (note.trim()) {
    useUnsentFolderPrompts.getState().retain(note)
  }
  const outcome = revealFolderAfterStartupRefusal(result, runtimeEnvironmentId)
  if (!params.isCancelled?.()) {
    params.onOpenChange(false, { preserveDraft: true })
  }
  return outcome
}
