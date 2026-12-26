import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'
import { ensureAgentStartupInTerminal } from '@/lib/workspace/creation/new-workspace'
import { seedNativeChatLaunchDraftForAgentTab } from '@/lib/agent-session/launch/prompt/agent-launch-prompt-delivery'
import { activateAndRevealFolderWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { FolderWorkspaceCreateResult } from '../../../../../../shared/folder-workspaces/folder-workspace-create'
import { beginStructuredAgentSessionProvisionalLaunch } from '@/lib/agent-session/structured-agent-session-provisional-tab'
import type { FolderWorkspaceLaunchPlan } from './folder-workspace-launch-planning'

type FolderWorkspaceOpening = {
  created: FolderWorkspaceCreateResult
  /** Null when the launch was cancelled during creation: the folder opens without its agent. */
  launch: FolderWorkspaceLaunchPlan | null
  startup: WorktreeStartupPayload | undefined
  quickAgent: TuiAgent | null
  runtimeEnvironmentId: string | null
}

/** Reveals the new folder and starts its agent there: as a chat, or in a terminal. */
export function openCreatedFolderWorkspace({
  created,
  launch,
  startup,
  quickAgent,
  runtimeEnvironmentId
}: FolderWorkspaceOpening): void {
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
    beginStructuredAgentSessionProvisionalLaunch({
      plan: chatPlan,
      hooks: {},
      declinedTerminal: { agentArgs: launch.agentArgs },
      target: { worktreeId: folderWorkspaceKey(workspace.id) },
      beforeOpen: () => revealWorkspace() !== false
    })
    return
  }
  const activation = revealWorkspace()
  if (!launch) {
    return
  }
  const { startupPlan, draftPrompt, hostStartsTerminal } = launch
  const draftTabId = hostStartsTerminal
    ? created.startupTerminal?.tabId
    : activation !== false
      ? activation.primaryTabId
      : undefined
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
    activation !== false
  ) {
    void ensureAgentStartupInTerminal({
      worktreeId: folderWorkspaceKey(workspace.id),
      primaryTabId: activation.primaryTabId,
      startup: startupPlan
    })
  }
}
