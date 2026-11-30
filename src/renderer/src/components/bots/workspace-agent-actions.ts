// Workspace-scoped chat actions: resolve Home and target through the single workspace resolver so
// actions inside a viewed teammate workspace stay in that workspace and never mutate the owner's Home.
import { openExistingStructuredSession } from '@/lib/agent-session/open/open-existing-structured-session'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { activateStructuredAgentSessionById } from '@/lib/agent-session/structured-agent-session-tab-activation'
import {
  newBotHomeChat,
  openBotChat,
  openBotHomeTab,
  refreshBotHost,
  startBotSession
} from '@/lib/bot-catalog'
import type { BotHomeOpenOptions } from '@/lib/shared-bot-pending-open'
import { revealWorkerPane } from '@/lib/open-orchestration-worker'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionTabId } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import { botHomePlaceholderAccount } from '../../../../shared/bots/bot-home-of'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BotSessionStartParams } from '../../../../shared/rpc-contract/bots-params'
import { openAgentSessionHistoryModal } from '../right-sidebar/ai-vault/panel/agent-session-history-modal'
import { openBotAutomation } from './bot-automation-open'
import { openBotSession } from './bot-session-open'
import {
  requireWorkspaceAgentRpcTarget,
  resolveWorkspaceAgentForAction,
  resolveWorkspaceAgentRpcTarget
} from './workspace-agent-resolution'

/** Keeps the workspace's Home Chat, or creates one if it has none that still fits. */
export async function openWorkspaceHomeChat(agent: Bot, workspaceId?: string): Promise<string> {
  const resolved = resolveWorkspaceAgentForAction(agent, workspaceId)
  if (resolved.teammateWorkspace === null) {
    return openBotChat(resolved.agent)
  }
  const { sessionId } = await callRuntimeRpc<{ sessionId: string }>(
    requireWorkspaceAgentRpcTarget(resolved),
    'bots.chat.open',
    { botId: resolved.agent.id }
  )
  await refreshBotHost(resolved.catalogHostId)
  return sessionId
}

/** Starts a fresh Home Chat for `workspaceId` without touching the owner's Home when viewing a teammate. */
export async function newWorkspaceHomeChat(agent: Bot, workspaceId?: string): Promise<string> {
  const resolved = resolveWorkspaceAgentForAction(agent, workspaceId)
  if (resolved.teammateWorkspace === null) {
    return newBotHomeChat(resolved.agent)
  }
  const { sessionId } = await callRuntimeRpc<{ sessionId: string }>(
    requireWorkspaceAgentRpcTarget(resolved),
    'bots.chat.reset',
    { botId: resolved.agent.id }
  )
  await refreshBotHost(resolved.catalogHostId)
  return sessionId
}

/** Starts a side chat in `workspaceId` without touching the owner's Home when viewing a teammate. */
export async function startWorkspaceAgentSession(
  agent: Bot,
  params: Omit<BotSessionStartParams, 'botId'>,
  workspaceId?: string
): Promise<string> {
  const resolved = resolveWorkspaceAgentForAction(agent, workspaceId)
  if (resolved.teammateWorkspace === null) {
    return startBotSession(resolved.agent, params)
  }
  const { sessionId } = await callRuntimeRpc<{ sessionId: string }>(
    requireWorkspaceAgentRpcTarget(resolved),
    'bots.session.start',
    { ...params, botId: resolved.agent.id }
  )
  return sessionId
}

/** Opens the workspace's Home tab in place; inside a teammate workspace, never switches to the owner's Home. */
export async function openWorkspaceHomeTab(
  agent: Bot,
  options?: BotHomeOpenOptions & { workspaceId?: string }
): Promise<boolean> {
  const resolved = resolveWorkspaceAgentForAction(agent, options?.workspaceId)
  if (resolved.teammateWorkspace === null) {
    return openBotHomeTab(resolved.agent, options)
  }
  cancelPendingBotThreadOpen()
  const target = resolveWorkspaceAgentRpcTarget(resolved)
  if (
    resolved.homeSessionId &&
    activateStructuredAgentSessionById({
      worktreeId: resolved.workspaceId,
      sessionId: resolved.homeSessionId,
      target: target ?? undefined,
      notifyOwner: target !== null
    })
  ) {
    return true
  }
  if (!target) {
    return false
  }
  const chatSessionId = await openWorkspaceHomeChat(resolved.agent, resolved.workspaceId).catch(
    (error: unknown) => {
      console.error('Failed to open the workspace Home chat:', error)
      return null
    }
  )
  if (options?.current?.() === false || !chatSessionId) {
    return false
  }
  return (
    (await openExistingStructuredSession(
      { workspaceId: resolved.workspaceId, sessionId: chatSessionId },
      { target, present: () => {} }
    )) === 'activated'
  )
}

/** Opens a chat row from the Chats panel inside the active workspace. */
export function openWorkspaceChatRow(
  agent: Bot,
  chat: BotChatTreeChat,
  workspaceId?: string
): void {
  const { run } = chat
  if (run) {
    // A terminal run has no chat: its terminal is what opens, else its run record.
    const host = parseExecutionHostId(agent.hostId)
    if (run.worktreeId && run.paneKey) {
      revealWorkerPane(run.worktreeId, run.paneKey, host?.kind === 'runtime' ? host.id : undefined)
    } else {
      openBotAutomation(agent.hostId, run.automationId, run.runId)
    }
    return
  }
  const resolved = resolveWorkspaceAgentForAction(agent, workspaceId)
  if (chat.closed) {
    openAgentSessionHistoryModal({
      workspace: { worktreeId: resolved.workspaceId },
      chatTabId: structuredAgentSessionTabId(chat.chatId),
      initialQuery: '',
      alongside: true
    })
  } else if (chat.origin === 'home') {
    if (resolved.teammateWorkspace !== null) {
      const targetAccountId = resolved.person === 'owner' ? null : resolved.person.accountId
      const isWorkspaceHome =
        chat.chatId === resolved.homeSessionId ||
        (targetAccountId !== null && botHomePlaceholderAccount(chat.chatId) === targetAccountId)
      if (isWorkspaceHome) {
        void openWorkspaceHomeTab(resolved.agent, { workspaceId: resolved.workspaceId })
      } else {
        openBotSession(resolved.agent, chat.chatId, resolved.workspaceId)
      }
    } else {
      void openWorkspaceHomeTab(resolved.agent)
    }
  } else {
    openBotSession(resolved.agent, chat.chatId, resolved.workspaceId)
  }
}
