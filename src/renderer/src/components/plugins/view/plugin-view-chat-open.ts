import type {
  PluginChatMessageOutcome,
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { canonicalExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { openReviewedBotChat } from '@/components/bots/bot-session-open'
import { openDesktopStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { targetBotLinkItem } from '@/lib/agent-session/open/bot-link-item-target'
import {
  focusTerminal,
  showLookupFailure
} from '@/lib/agent-session/open/open-located-agent-message-sender'
import { terminalEnvironmentId } from '@/lib/agent-session/open/paired-server-open'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { selectFocusedChatTab } from '@/lib/focused-chat-workers'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { fail, resolveWorkspace } from './plugin-view-host-actions'

type OpenChatRequest = Extract<PluginViewRequest, { kind: 'open-chat' }>

/** The chat now shown, which after a `/clear` can be another session than the asked one; a terminal
 *  agent shows no chat. */
type Shown = { chatSessionId: string | null }

/** A jump through a long history can take longer; it goes on after the plugin has its answer. */
const JUMP_REPLY_MS = 10_000

/** `workspace.open` of an agent: the path Orca's own lists use, which reveals a closed tab, reaches a
 *  paired host, and explains its own failures to the person. */
export async function openPluginChat(request: OpenChatRequest): Promise<PluginViewReply> {
  const { requestId, workspaceId, sessionId, messageId } = request
  const bot = readBotsEnabled() ? findBotByWorkspace(readBots(), workspaceId) : null
  const shown = await (bot
    ? openReviewedBotChat(bot, sessionId).then((opened) => (opened ? focusedChat() : null))
    : openWorkspaceAgent(request))
  if (!shown) {
    return fail(requestId, 'chat_not_opened', 'Orca could not open that chat.')
  }
  return {
    requestId,
    ok: true,
    ...(messageId ? { message: await jumpToMessage(shown, messageId) } : {})
  }
}

function focusedChat(): Shown {
  const state = useAppStore.getState()
  return { chatSessionId: selectFocusedChatTab(state, state.activeWorktreeId)?.entityId ?? null }
}

async function openWorkspaceAgent({
  workspaceId,
  sessionId
}: OpenChatRequest): Promise<Shown | null> {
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
    { target: host, retry: 'open' }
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

function jumpToMessage(
  { chatSessionId }: Shown,
  messageId: string
): Promise<PluginChatMessageOutcome> {
  if (chatSessionId === null) {
    return Promise.resolve('not_found')
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('unknown'), JUMP_REPLY_MS)
    targetBotLinkItem(chatSessionId, messageId, (outcome) => {
      clearTimeout(timer)
      resolve(outcome)
    })
  })
}
