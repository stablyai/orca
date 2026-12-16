import { toast } from 'sonner'
import type { AssistantRecord } from '../../../../shared/assistants/assistant-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { reportAgentWorkspaceActivation } from '@/lib/workspace/activation/worktree-activation-outcome'
import { captureAgentTabLaunchContext } from '@/lib/agent-session/launch/pane/agent-tab-launch-context'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'

function failed(error: unknown): void {
  toast.error(translate('assistants.actionFailed', 'Assistant action failed'), {
    description: error instanceof Error ? error.message : String(error)
  })
}

/** Asks for a folder, then pins `agent` with its chats kept there. */
export async function pinAssistant(agent: TuiAgent): Promise<void> {
  try {
    const folderPath = await window.api.repos.pickFolder()
    if (folderPath) {
      await window.api.assistants.add({ agent, folderPath })
    }
  } catch (error) {
    failed(error)
  }
}

export async function unpinAssistant(assistant: AssistantRecord): Promise<void> {
  await window.api.assistants.remove({ id: assistant.id }).catch(failed)
}

/** Shows the assistant's workspace for a chat; false when its folder can't open there (moved, say). */
function revealAssistantWorkspace(assistant: AssistantRecord): boolean {
  // The chat is the workspace's first surface, so no empty terminal is seeded beside it.
  const outcome = activateAndRevealFolderWorkspaceWithOutcome(assistant.folderWorkspaceId, {
    providesInitialSurface: true
  })
  return reportAgentWorkspaceActivation(outcome, assistant.agent)
}

export function newAssistantChat(assistant: AssistantRecord): void {
  if (!revealAssistantWorkspace(assistant)) {
    return
  }
  const worktreeId = folderWorkspaceKey(assistant.folderWorkspaceId)
  const { groupId, focusIntent } = captureAgentTabLaunchContext(worktreeId)
  launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    focusIntent,
    agent: assistant.agent,
    requestedSurface: 'chat',
    worktreeId,
    groupId
  })
}

/** Shows one of its chats, reopening a closed one. */
export async function openAssistantChat(
  assistant: AssistantRecord,
  sessionId: string
): Promise<void> {
  if (!revealAssistantWorkspace(assistant)) {
    return
  }
  const worktreeId = folderWorkspaceKey(assistant.folderWorkspaceId)
  // A chat with a tab already is shown there; only a closed one goes back through its host.
  const state = useAppStore.getState()
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find((entry) => entry.entityId === sessionId)
  if (tab) {
    state.activateTab(tab.id, { worktreeId })
    return
  }
  await window.api.assistants.openChat({ id: assistant.id, sessionId }).catch(failed)
}
