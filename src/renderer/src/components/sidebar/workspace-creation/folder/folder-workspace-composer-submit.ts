import { toast } from 'sonner'
import {
  buildFolderWorkspaceStartupPayload,
  buildFolderWorkspaceHostStartupPayload
} from './folder-workspace-startup-payload'
import { reviewSetupTrustMismatch } from '@/store/slices/worktrees/create/created-worktree-setup-trust'
import { projectGroupHookTrustKey } from '../../../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { ensureAgentLaunchPreferences } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { resolveAgentStartupPlanInputs } from '../../../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { ensureAgentStartupInTerminal } from '@/lib/workspace/creation/new-workspace'
import { seedNativeChatLaunchDraftForAgentTab } from '@/lib/agent-session/launch/prompt/agent-launch-prompt-delivery'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { buildAgentStartupPlan } from '../../../../../../shared/agent-launch/startup/tui-agent-startup'
import { activateAndRevealFolderWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { claimCreatedWorkspaceInCurrentWindow } from '@/lib/workspace/ownership/claim-created-in-window'
import { isWorkspaceWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  resolveFolderWorkspaceName,
  toFolderWorkspaceLinkedTask
} from './folder-workspace-source-selection'
import { persistCreationMetadata } from '@/lib/workspace/creation/worktree-creation-meta'
import {
  planAgentSessionLaunch,
  adoptAgentSessionLaunchVerdict
} from '@/lib/agent-session/launch/routing/agent-session-launch-plan'

import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveExecutionHostAgentStartupShell } from '@/runtime/hosts/platform/execution-host-facts'
import {
  buildFolderWorkspaceLinkedStartupPlan,
  getFolderWorkspaceAgentLaunchFact,
  resolveFolderWorkspaceLaunchDraft
} from './folder-workspace-agent-startup'

import { translate } from '@/i18n/i18n'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { SubmitFolderWorkspaceCreateParams } from './folder-workspace-composer-submit-input'

export async function submitFolderWorkspaceCreate({
  projectGroup,
  setupSupported = false,
  setupApproval,
  isCancelled = () => false,
  name,
  lastAutoName,
  linkedWorkItem,
  linkedTaskSourceContext,
  note,
  tags = [],
  quickAgent,
  launchChoice,
  launchInputs,
  legacyLaunchInputs,
  sessionOptions: requestedSessionOptions,
  chatSessionOptions: requestedChatSessionOptions,
  autoRenameBranchFromWork,
  settings,
  agentCmdOverrides,
  agentArgs: requestedAgentArgs,
  agentEnv,
  terminalWindowsShell,
  launchSource = 'sidebar',
  runtimeEnvironmentId = null,
  createFolderWorkspace,
  onOpenChange
}: SubmitFolderWorkspaceCreateParams): Promise<boolean> {
  const legacyInputs = legacyLaunchInputs ?? launchInputs
  const agentArgs = legacyInputs ? legacyInputs.agentArgs : requestedAgentArgs
  const sessionOptions = launchInputs ? launchInputs.sessionOptions : requestedSessionOptions
  const chatSessionOptions = launchInputs
    ? launchInputs.chatSessionOptions
    : requestedChatSessionOptions
  const workspaceName = resolveFolderWorkspaceName({
    projectGroup,
    name,
    lastAutoName,
    linkedWorkItem
  })
  const launchHost = getFolderWorkspaceAgentLaunchFact(
    useAppStore.getState(),
    readRuntimeStatuses(),
    projectGroup
  )
  const launchPlatform = launchHost.kind === 'known' ? launchHost.platform : null
  // SSH folders use the plain orca relay shim; keep the Linux-only local executable rename out of remote launches.
  const launchIsRemote = Boolean(projectGroup.connectionId)
  const launchShell = resolveExecutionHostAgentStartupShell(launchHost, terminalWindowsShell)
  const preferences =
    quickAgent && settings
      ? await ensureAgentLaunchPreferences(useAppStore.getState(), {
          kind: 'folder',
          runtimeEnvironmentId,
          executionHostId: getRepoExecutionHostId(projectGroup)
        })
      : undefined
  const effectiveSettings = settings
    ? {
        ...settings,
        agentLaunchChoices: launchInputs
          ? {}
          : (preferences?.agentLaunchChoices ?? settings.agentLaunchChoices)
      }
    : settings
  const startupPlan =
    quickAgent && launchPlatform && linkedWorkItem
      ? buildFolderWorkspaceLinkedStartupPlan({
          agent: quickAgent,
          settings: effectiveSettings,
          linkedWorkItem,
          note,
          agentCmdOverrides,
          agentArgs,
          sessionOptions,
          agentEnv,
          platform: launchPlatform,
          shell: launchShell,
          isRemote: launchIsRemote
        })
      : quickAgent && launchPlatform
        ? buildAgentStartupPlan({
            ...resolveAgentStartupPlanInputs({
              agent: quickAgent,
              settings: effectiveSettings ?? { agentCmdOverrides },
              agentArgs: settings ? agentArgs : (agentArgs ?? null),
              sessionOptions,
              platform: launchPlatform,
              shell: launchShell,
              isRemote: launchIsRemote
            }),
            ...(agentEnv ? { agentEnv } : {}),
            prompt: note,
            allowEmptyPromptLaunch: true
          })
        : null
  // Argv prefill embeds the draft in launchCommand, so draftPrompt alone cannot detect it.
  const launchDraftPrompt =
    quickAgent && linkedWorkItem ? resolveFolderWorkspaceLaunchDraft(linkedWorkItem, note) : null
  const launchRequest = quickAgent
    ? {
        requestId: createBrowserUuid(),
        agent: quickAgent,
        ...(sessionOptions ? { launchOptions: sessionOptions } : {}),
        ...(chatSessionOptions !== undefined ? { chatLaunchOptions: chatSessionOptions } : {}),
        workspace: {
          kind: 'folder' as const,
          runtimeEnvironmentId,
          executionHostId: getRepoExecutionHostId(projectGroup)
        },
        prompt: launchDraftPrompt ?? note,
        promptDelivery: launchDraftPrompt ? ('draft' as const) : ('auto-submit' as const)
      }
    : null
  // Creation retains its chosen route, but admission after materialization may fall back.
  const plan = launchRequest
    ? launchChoice
      ? adoptAgentSessionLaunchVerdict({
          ...launchRequest,
          route: launchChoice.route,
          executionHostId: launchChoice.executionHostId
        })
      : planAgentSessionLaunch(useAppStore.getState(), launchRequest)
    : null
  const structuredLaunch = plan?.route === 'structured-native-chat'
  const hostStartsTerminal =
    setupSupported && Boolean(runtimeEnvironmentId) && Boolean(quickAgent) && !structuredLaunch
  if (quickAgent && !hostStartsTerminal && launchHost.kind === 'withheld') {
    throw new Error(launchHost.reason)
  }
  if (quickAgent && !structuredLaunch && !hostStartsTerminal && !startupPlan) {
    throw new Error(
      translate(
        'agentPicker.workspaceStartupFailed',
        'Could not start {{agent}}. Check Arguments in this setup and try again.',
        { agent: getAgentLabel(quickAgent) }
      )
    )
  }
  // Show pending rename only when the submitted prompt can produce a naming message.
  const pendingFirstAgentMessageRename =
    autoRenameBranchFromWork === true &&
    !name.trim() &&
    !linkedWorkItem &&
    Boolean(quickAgent) &&
    note.trim().length > 0

  if (startupPlan && !startupPlan.launchToken) {
    startupPlan.launchToken = createBrowserUuid()
  }
  const result = await createFolderWorkspace({
    ...(setupSupported ? setupApproval : {}),
    ...(setupSupported && structuredLaunch ? { agentLaunchMode: 'structured' as const } : {}),
    ...(hostStartsTerminal
      ? {
          ...buildFolderWorkspaceHostStartupPayload({
            quickAgent,
            note,
            launchDraftPrompt,
            agentArgs,
            sessionOptions,
            launchSource
          })
        }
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
  if (isWorkspaceWindow()) {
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
  if (tags.length > 0) {
    const folderWorktree = folderWorkspaceToWorktree(workspace)
    // Why: same route the Tags menu uses, so tags land on the host that owns the folder; not awaited so the handoff stays fast.
    void persistCreationMetadata({
      worktreeId: folderWorktree.id,
      workspaceName: workspace.name,
      note: undefined,
      tags,
      write: (worktreeId, updates) =>
        useAppStore.getState().updateWorktreeMeta(worktreeId, updates, {
          executionHostId: folderWorktree.hostId ?? 'local'
        })
    })
  }
  const launchFailed = isCancelled()

  const startup = buildFolderWorkspaceStartupPayload({
    quickAgent,
    startupPlan,
    launchInputs,
    requestedAgentArgs,
    sessionOptions,
    launchDraftPrompt,
    note,
    launchSource
  })
  if (result.warning) {
    toast.warning(result.warning)
  }
  onOpenChange(false)
  try {
    const activationHolder: {
      value: ReturnType<typeof activateAndRevealFolderWorkspace>
    } = { value: false }
    const revealWorkspace = (): boolean => {
      activationHolder.value = activateAndRevealFolderWorkspace(workspace.id, {
        agent: launchFailed ? null : quickAgent,
        ...(!launchFailed && !structuredLaunch && !hostStartsTerminal && startup
          ? { startup }
          : {}),
        ...(result.setup ? { setup: result.setup } : {}),
        backendStartupTerminalSpawned: result.startupTerminal?.spawned === true,
        ...(!launchFailed && structuredLaunch ? { providesInitialSurface: true } : {}),
        runtimeEnvironmentId
      })
      return activationHolder.value !== false
    }
    if (!launchFailed && plan?.route === 'structured-native-chat') {
      beginStructuredAgentSessionProvisionalLaunch({
        plan,
        hooks: {},
        declinedTerminal: { agentArgs },
        target: { worktreeId: folderWorkspaceKey(workspace.id) },
        beforeOpen: revealWorkspace
      })
    } else {
      revealWorkspace()
    }
    const activation = activationHolder.value
    const draftTabId = hostStartsTerminal
      ? result.startupTerminal?.tabId
      : activation !== false
        ? activation.primaryTabId
        : undefined
    if (!launchFailed && !structuredLaunch && quickAgent && launchDraftPrompt && draftTabId) {
      // TUI prefill needs a separate chat-composer copy to remain visible after switching views.
      seedNativeChatLaunchDraftForAgentTab({
        tabId: draftTabId,
        agent: quickAgent,
        text: launchDraftPrompt
      })
    }
    if (
      !launchFailed &&
      !runtimeEnvironmentId &&
      !structuredLaunch &&
      startupPlan &&
      (startupPlan.followupPrompt || startupPlan.draftPrompt) &&
      activation !== false
    ) {
      void ensureAgentStartupInTerminal({
        worktreeId: folderWorkspaceKey(workspace.id),
        primaryTabId: activation.primaryTabId,
        startup: startupPlan
      })
    }
  } catch (error) {
    // Creation succeeded; a transient activation failure must not keep its completed modal open.
    console.error('Failed to activate folder workspace after create:', error)
  }
  return true
}
