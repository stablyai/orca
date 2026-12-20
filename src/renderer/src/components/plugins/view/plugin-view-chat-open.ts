import {
  PLUGIN_OPEN_CHAT_TIMEOUT_MS,
  type PluginChatMessageOutcome,
  type PluginViewReply,
  type PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import type { Bot } from '../../../../../shared/bot-types'
import { canonicalExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { openReviewedBotChat } from '@/components/bots/bot-session-open'
import { resolveWorkspaceAction } from '@/components/bots/workspace-agent-target'
import {
  activateAiVaultStructuredSession,
  openDesktopStructuredSession
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import {
  focusTerminal,
  showLookupFailure
} from '@/lib/agent-session/open/open-located-agent-message-sender'
import { terminalEnvironmentId } from '@/lib/agent-session/open/paired-server-open'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { fail, resolveWorkspace } from './plugin-view-host-actions'

type OpenChatRequest = Extract<PluginViewRequest, { kind: 'open-chat' }>

/** The chat now shown, which after a `/clear` can be another session than the asked one; a terminal
 *  agent shows no chat. */
type Shown = { chatSessionId: string | null } | 'in-another-window'

/** A jump through a long history can take longer; it goes on after the plugin has its answer. */
const JUMP_REPLY_MS = 10_000
/** Kept free of the request's time, so an answer still reaches main after a slow open. */
const REPLY_RESERVE_MS = 2_000

/** `workspace.open` of an agent: the path Orca's own lists use, which reveals a closed tab, reaches a
 *  paired host, and explains its own failures to the person. */
export async function openPluginChat(request: OpenChatRequest): Promise<PluginViewReply> {
  const answerBy = Date.now() + PLUGIN_OPEN_CHAT_TIMEOUT_MS - REPLY_RESERVE_MS
  const { requestId, workspaceId, messageId } = request
  const bot = readBotsEnabled() ? findBotByWorkspace(readBots(), workspaceId) : null
  const shown = await (bot ? openAgentChat(bot, request) : openWorkspaceAgent(request))
  if (!shown) {
    return fail(requestId, 'chat_not_opened', 'Orca could not open that chat.')
  }
  return {
    requestId,
    ok: true,
    ...(messageId ? { message: await messageOutcome(shown, messageId, answerBy) } : {})
  }
}

/** One of an agent's chats, in the workspace asked for: a viewed teammate's stays in their view, and a
 *  chat another window holds opens there, taking its message along. */
async function openAgentChat(bot: Bot, request: OpenChatRequest): Promise<Shown | null> {
  const { workspaceId, sessionId, messageId } = request
  const resolved = resolveWorkspaceAction(bot, workspaceId)
  if (!resolved.isOwnWorkspace) {
    const opened =
      resolved.target !== null &&
      (await activateAiVaultStructuredSession(
        { structuredSession: { sessionId, workspaceId: resolved.workspaceId } },
        { retry: () => openPluginChat(request) },
        resolved.activationTarget
      ))
    return opened ? focusedChat() : null
  }
  const taken = await new Promise<boolean | null>((resolve) => {
    const target = { kind: 'chat', sessionId, ...(messageId ? { itemId: messageId } : {}) } as const
    if (!routeBotOpen(bot, target, resolve)) {
      resolve(null)
    }
  })
  if (taken !== null) {
    return taken ? 'in-another-window' : null
  }
  if (await openReviewedBotChat(bot, sessionId)) {
    return focusedChat()
  }
  if (messageId) {
    // The failure's own Retry opens the chat alone; as with a bot link, the message waits for it.
    targetBotLinkItem(sessionId, messageId)
  }
  return null
}

function focusedChat(): Shown {
  const state = useAppStore.getState()
  return { chatSessionId: selectFocusedChatTab(state, state.activeWorktreeId)?.entityId ?? null }
}

async function openWorkspaceAgent(request: OpenChatRequest): Promise<Shown | null> {
  const { workspaceId, sessionId } = request
  const workspace = resolveWorkspace(workspaceId)
  const host =
    workspace &&
    ipcOrRuntimeTargetForHostId(
      canonicalExecutionHostId(workspace.hostId) ??
        getExecutionHostIdForWorktree(useAppStore.getState(), workspace.id)
    )
  if (!host) {
    return null
  }
  const result = await openDesktopStructuredSession(
    { kind: 'history', structuredSession: { workspaceId: workspace.id, sessionId } },
    { target: host, retry: () => openPluginChat(request) }
  )
  if (result.kind === 'opened') {
    return { chatSessionId: result.target.sessionId }
  }
  return result.kind === 'terminal' &&
    (await focusTerminal(result.handle, terminalEnvironmentId(host, result), {
      lookupFailure: (failure) => showLookupFailure(failure, undefined)
    }))
    ? { chatSessionId: null }
    : null
}

function messageOutcome(
  shown: Shown,
  messageId: string,
  answerBy: number
): Promise<PluginChatMessageOutcome> {
  if (shown === 'in-another-window') {
    // That window jumps to it, and says nothing back.
    return Promise.resolve('unknown')
  }
  const { chatSessionId } = shown
  if (chatSessionId === null) {
    return Promise.resolve('not_found')
  }
  return new Promise((resolve) => {
    const wait = Math.max(0, Math.min(JUMP_REPLY_MS, answerBy - Date.now()))
    const timer = setTimeout(() => resolve('unknown'), wait)
    targetBotLinkItem(chatSessionId, messageId, (outcome) => {
      clearTimeout(timer)
      resolve(outcome)
    })
  })
}
