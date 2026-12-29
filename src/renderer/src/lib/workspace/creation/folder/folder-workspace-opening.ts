import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'
import { ensureAgentStartupInTerminal } from '@/lib/workspace/creation/new-workspace'
import { seedNativeChatLaunchDraftForAgentTab } from '@/lib/agent-session/launch/prompt/agent-launch-prompt-delivery'
import { activateAndRevealFolderWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceToWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { startAgentLaunchInBackground } from '@/lib/agent-session/launch/new-tab/background-agent-launch'
import { agentLaunchPromptArrived } from '@/lib/agent-session/launch/prompt/new-agent-prompt-outcome'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { seedBackgroundWorktreeCreationTerminals } from '@/lib/workspace/creation/worktree-creation-background-mount'
import { showWorkspaceReadyToast } from '@/lib/workspace/creation/worktree-creation-ready-toast'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { FolderWorkspaceCreateResult } from '#shared/folder-workspaces/folder-workspace-create'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import { captureNativeChatComposerFocusIntent } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import type { FolderWorkspaceLaunchPlan } from './folder-workspace-launch-planning'

type FolderWorkspaceOpening = {
  created: FolderWorkspaceCreateResult
  /** Null when the launch was cancelled during creation: the folder opens without its agent. */
  launch: FolderWorkspaceLaunchPlan | null
  startup: WorktreeStartupPayload | undefined
  quickAgent: TuiAgent | null
  runtimeEnvironmentId: string | null
}

/** Reveals the new folder and starts its agent there: as a chat, or in a terminal. False when nothing has
 *  the task. */
export function openCreatedFolderWorkspace({
  created,
  launch,
  startup,
  quickAgent,
  runtimeEnvironmentId
}: FolderWorkspaceOpening): boolean | Promise<boolean> {
  const { folderWorkspace: workspace } = created
  const chatPlan = launch?.chatPlan
  const startsTerminalHere = launch !== null && !chatPlan && !launch.hostStartsTerminal
  const revealWorkspace = () =>
    activateAndRevealFolderWorkspace(workspace.id, {
      agent: launch ? quickAgent : null,
      ...(startsTerminalHere && startup ? { startup } : {}),
      ...(created.setup ? { setup: created.setup } : {}),
      backendStartupTerminalSpawned: created.startupTerminal?.spawned === true,
      ...(chatPlan ? { providesInitialSurface: true } : {}),
      runtimeEnvironmentId
    })
  if (chatPlan) {
    const started = beginStructuredAgentSessionProvisionalLaunch({
      plan: chatPlan,
      // An intent opens the chat before the host answers; a declined draft must still reach the terminal.
      focusIntent:
        chatPlan.promptDelivery === 'draft' ? undefined : captureNativeChatComposerFocusIntent(),
      hooks: {},
      declinedTerminal: { agentArgs: launch.agentArgs },
      target: { worktreeId: folderWorkspaceKey(workspace.id) },
      beforeOpen: () => revealWorkspace() !== false
    })
    return chatPlan.prompt || chatPlan.promptAttachments?.length
      ? agentLaunchPromptArrived(started)
      : true
  }
  const activation = revealWorkspace()
  if (launch) {
    const delivery = deliverTerminalPrompt(
      { created, launch, quickAgent, runtimeEnvironmentId },
      activation === false ? undefined : activation.primaryTabId
    )
    // The server says only in a warning that the agent's terminal did not start.
    return launch.hostStartsTerminal
      ? created.startupTerminal?.spawned === true
      : activation !== false && delivery
  }
  return true
}

/** Starts the new folder's agent, setup and terminals without opening it. False when the agent did not start. */
export async function startCreatedFolderWorkspaceInBackground(
  { created, launch, startup, quickAgent, runtimeEnvironmentId }: FolderWorkspaceOpening,
  projectGroup: ProjectGroup
): Promise<boolean> {
  const { folderWorkspace: workspace } = created
  const worktreeId = folderWorkspaceKey(workspace.id)
  const chatPlan = launch?.chatPlan
  const agent = launch ? quickAgent : null
  const startsTerminalHere = launch !== null && !chatPlan && !launch.hostStartsTerminal
  const terminalStartup = startsTerminalHere ? startup : undefined
  const backendSpawned = created.startupTerminal?.spawned === true
  const primaryTabId = seedBackgroundWorktreeCreationTerminals({
    worktreeId,
    request: { agent },
    result: created,
    windowStartup: {
      agent,
      ...(terminalStartup ? { startup: terminalStartup } : {}),
      terminalOptions: {
        ...(terminalStartup ? { createNewTerminalForStartup: true } : {}),
        ...(backendSpawned ? { backendStartupTerminalSpawned: true } : {})
      }
    },
    defaultTabs: undefined,
    setupIsOnlySurface: false,
    structuredLaunch: Boolean(chatPlan),
    backendSpawned,
    onCreationHost: {},
    runtimeEnvironmentId
  })
  const hostId = getRepoExecutionHostId(projectGroup)
  showWorkspaceReadyToast({ ...folderWorkspaceToWorktree(workspace), hostId }, hostId, true)
  if (!launch) {
    return true
  }
  if (!chatPlan) {
    const delivery = deliverTerminalPrompt(
      { created, launch, quickAgent, runtimeEnvironmentId },
      primaryTabId
    )
    if (launch.hostStartsTerminal) {
      return backendSpawned
    }
    // An older server opens the terminal when asked, and says itself when it could not.
    return runtimeEnvironmentId !== null || (primaryTabId !== null && delivery)
  }
  // The chat plan is quickAgent's; the launch also needs it as a TUI agent for a declined chat.
  if (!quickAgent) {
    return false
  }
  const result = launchAgentInNewTabWithOutcome({
    agentSessionLaunchPlan: chatPlan,
    agent: quickAgent,
    worktreeId,
    // What its terminal takes where the host declines the chat.
    prompt: chatPlan.prompt,
    promptAttachments: chatPlan.promptAttachments,
    promptDelivery: chatPlan.promptDelivery,
    agentArgs: launch.agentArgs,
    sessionOptions: launch.sessionOptions,
    activate: false,
    opensChatBehind: true
  })
  return (
    (await startAgentLaunchInBackground(result, worktreeId)) && agentLaunchPromptArrived(result)
  )
}

/** Hands the agent's terminal what its command could not carry. No tab id means the folder did not open. */
function deliverTerminalPrompt(
  {
    created,
    launch,
    quickAgent,
    runtimeEnvironmentId
  }: Omit<FolderWorkspaceOpening, 'launch' | 'startup'> & { launch: FolderWorkspaceLaunchPlan },
  primaryTabId: string | null | undefined
): boolean | Promise<boolean> {
  const { startupPlan, draftPrompt, hostStartsTerminal } = launch
  const draftTabId = hostStartsTerminal ? created.startupTerminal?.tabId : primaryTabId
  if (quickAgent && draftPrompt && draftTabId) {
    // TUI prefill needs a separate chat-composer copy to remain visible after switching views.
    seedNativeChatLaunchDraftForAgentTab({
      tabId: draftTabId,
      agent: quickAgent,
      text: draftPrompt
    })
  }
  if (
    !runtimeEnvironmentId &&
    startupPlan &&
    (startupPlan.followupPrompt || startupPlan.draftPrompt) &&
    primaryTabId !== undefined
  ) {
    return ensureAgentStartupInTerminal({
      worktreeId: folderWorkspaceKey(created.folderWorkspace.id),
      primaryTabId,
      startup: startupPlan
    }).catch(() => false)
  }
  return true
}
