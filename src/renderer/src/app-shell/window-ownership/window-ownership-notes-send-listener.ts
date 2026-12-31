import { addQuoteToAgent } from '@/components/native-chat/selection-quotes/native-chat-workspace-selection'
import { lastEnteredDoneAt } from '@/components/dashboard/rows/agent-finished-timestamp'
import { resolveAgentRowPaneLiveTitle } from '@/components/dashboard/rows/agent-row-pane-live-title'
import { agentWorkspaceId } from '@/components/editor/review-note-delivery/notes-agent-checkout'
import { orderSendTargetsByWorktreeAgentRows } from '@/components/editor/review-note-delivery/review-notes-send-target-order'
import { getSharedWorktreeAgentRowsSelector } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows-projection'
import { translate } from '@/i18n/i18n'
import { sendMessageToAgent } from '@/lib/agent-session/messaging/agent-message-send'
import { agentSendDisabledReasonLabel } from '@/lib/agent-session/messaging/agent-send-disabled-reason-label'
import { deriveNotesSendAgentTargets } from '@/lib/agent-session/messaging/notes-send-agent-targets'
import { workspaceTabById } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { getStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { projectedStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { agentRowDisplayDotState } from '#shared/agent-row-dot-state'
import { getAgentRowConversationName } from '#shared/agent-status/presentation/agent-row-conversation-name'
import { getAgentRowPrimaryText } from '#shared/agent-status/presentation/agent-row-primary-text'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type {
  OwnershipNotesSendTargetsQuery,
  OwnershipNotesSendTargetsReply,
  OwnershipSendNotesToAgentReply,
  OwnershipSendNotesToAgentRequest,
  OwnershipSendNotesToAgentResult,
  WindowLocalNotesSendTarget
} from '#shared/window-ownership/window-ownership-contracts'

function resolveCrossWindowRowName(
  state: AppState,
  agent: DashboardAgentRow,
  chatNames: ReturnType<typeof getStructuredChatTabNames>
): string {
  const parentPaneKey = agent.entry.orchestration?.parentPaneKey
  const usesParentTab =
    agent.lineage?.depth === 1 &&
    parentPaneKey !== undefined &&
    parsePaneKey(parentPaneKey)?.tabId === agent.tab.id
  if (agent.rowSource === 'subagent' || usesParentTab) {
    return getAgentRowPrimaryText(agent.entry)
  }
  const worktreeId = agent.tab.worktreeId
  const structuredTab = workspaceTabById(state.unifiedTabsByWorktree[worktreeId], agent.tab.id)
  if (structuredTab?.contentType === 'agent-session') {
    return (
      projectedStructuredChatTabName(structuredTab, chatNames) ||
      getAgentRowPrimaryText(agent.entry)
    )
  }
  const liveTab = (state.tabsByWorktree[worktreeId] ?? []).find((tab) => tab.id === agent.tab.id)
  const baseTab = liveTab ?? agent.tab
  const ownLeafId = parsePaneKey(agent.paneKey)?.leafId
  const paneLiveTitle = resolveAgentRowPaneLiveTitle(
    state.terminalLayoutsByTabId[agent.tab.id],
    state.runtimePaneTitlesByTabId[agent.tab.id],
    ownLeafId,
    agent.runtimePaneId
  )
  const conversationName = getAgentRowConversationName(
    baseTab,
    agent.agentType,
    state.settings?.tabAutoGenerateTitle === true,
    paneLiveTitle,
    agent.entry.providerSession?.id
  )
  return conversationName ?? getAgentRowPrimaryText(agent.entry)
}

function resolveCrossWindowRowTimestamp(agent: DashboardAgentRow | null): number | null {
  if (!agent) {
    return null
  }
  const doneAt = lastEnteredDoneAt(agent)
  if (doneAt !== null) {
    return doneAt
  }
  const startedAt = agent.startedAt > 0 ? agent.startedAt : agent.entry.stateStartedAt
  return startedAt > 0 ? startedAt : null
}

export function listLocalNotesSendTargetsForWorkspace(
  worktreeId: string,
  state: AppState = useAppStore.getState()
): WindowLocalNotesSendTarget[] {
  const chatNames = getStructuredChatTabNames()
  const sendTargets = deriveNotesSendAgentTargets(state, worktreeId, chatNames)
  if (sendTargets.length === 0) {
    return []
  }
  const agentRows = getSharedWorktreeAgentRowsSelector(worktreeId)(state)
  return orderSendTargetsByWorktreeAgentRows(sendTargets, agentRows).map(({ target, agent }) => {
    const worksIn = agentWorkspaceId(state, worktreeId, target)
    return {
      paneKey: target.paneKey,
      tabId: target.tabId,
      messageTarget: target.messageTarget,
      agentType: target.agentType ?? agent?.agentType,
      tabTitle: target.tabTitle,
      name: agent ? resolveCrossWindowRowName(state, agent, chatNames) : '',
      dotState: agent ? agentRowDisplayDotState(agent) : 'idle',
      timestampMs: resolveCrossWindowRowTimestamp(agent),
      status: target.status,
      ...(target.disabledReason ? { disabledReason: target.disabledReason } : {}),
      ...(worksIn !== worktreeId ? { worksIn } : {})
    }
  })
}

export async function executeCrossWindowNotesSend(
  request: OwnershipSendNotesToAgentRequest
): Promise<OwnershipSendNotesToAgentResult> {
  const worktreeId = request.workspace.workspaceKey
  const state = useAppStore.getState()
  const currentTarget = deriveNotesSendAgentTargets(
    state,
    worktreeId,
    getStructuredChatTabNames()
  ).find((candidate) => candidate.paneKey === request.paneKey)

  const goneReason =
    request.target.kind === 'terminal'
      ? translate(
          'auto.components.editor.ReviewNotesSendMenu.terminalGone',
          'Terminal is no longer available'
        )
      : translate('auto.components.editor.ReviewNotesSendMenu.chatGone', 'Chat is no longer open')

  if (!currentTarget) {
    return { status: 'not-writable', code: 'target-gone', disabledReason: goneReason }
  }
  if (currentTarget.status !== 'eligible') {
    return {
      status: 'not-writable',
      code: 'target-disabled',
      disabledReason: currentTarget.disabledReason
        ? agentSendDisabledReasonLabel(currentTarget.disabledReason)
        : goneReason
    }
  }
  if (request.mode === 'add-to-chat') {
    const result = await addQuoteToAgent(worktreeId, currentTarget.messageTarget, request.prompt)
    return {
      status: result.status,
      ...(result.code ? { code: result.code } : {})
    }
  }
  const result = await sendMessageToAgent({
    worktreeId,
    prompt: request.prompt,
    imagePaths: request.imagePaths,
    sourceHostId: request.sourceHostId,
    target: currentTarget.messageTarget
  })
  return {
    status: result.status,
    ...(result.code ? { code: result.code } : {})
  }
}

export function handleNotesSendTargetsQuery(
  query: OwnershipNotesSendTargetsQuery,
  reply: (response: OwnershipNotesSendTargetsReply) => void
): void {
  try {
    const targets = listLocalNotesSendTargetsForWorkspace(query.workspace.workspaceKey)
    reply({ requestId: query.requestId, targets })
  } catch {
    reply({ requestId: query.requestId, targets: [] })
  }
}

export async function handleSendNotesToAgentRequest(
  request: OwnershipSendNotesToAgentRequest,
  reply: (response: OwnershipSendNotesToAgentReply) => void
): Promise<void> {
  try {
    const result = await executeCrossWindowNotesSend(request)
    reply({ requestId: request.requestId, result })
  } catch {
    reply({
      requestId: request.requestId,
      result: { status: 'status-unavailable', code: 'runtime-unverifiable' }
    })
  }
}
