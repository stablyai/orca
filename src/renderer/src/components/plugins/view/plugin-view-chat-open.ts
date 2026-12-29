import {
  PLUGIN_CHAT_REFUSED_CODE,
  PLUGIN_CHAT_RETRY_CODE,
  PLUGIN_OPEN_CHAT_TIMEOUT_MS,
  type PluginChatMessageOutcome,
  type PluginViewReply,
  type PluginViewRequest
} from '#shared/plugins/view/plugin-view-protocol'
import type { Bot } from '#shared/bot-types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { findBotGroupRoomOfSession, isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { selectActiveBotGroupRoomId } from '@/lib/bot-group-catalog'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import type { StructuredSessionOpenFailure } from '#shared/agent-session/view/open-structured-agent-session'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { openReviewedBotChat } from '@/components/bots/chats/bot-session-open'
import { resolveWorkspaceAction } from '@/components/bots/work/workspace-agent-target'
import {
  activateAiVaultStructuredSession,
  openDesktopStructuredSession,
  type ChatOpenReport
} from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { targetBotLinkItemAndTell } from '@/lib/agent-session/open/bot-link-item-outcome'
import {
  focusTerminal,
  showLookupFailure
} from '@/lib/agent-session/open/open-located-agent-message-sender'
import { terminalEnvironmentId } from '@/lib/agent-session/open/paired-server-open'
import { readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { routeBotOpen } from '@/lib/workspace/ownership/route-bot-open'
import {
  isConnectedRuntimeHostState,
  runtimeHostConnectionStateForEntry
} from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import { fail } from './plugin-view-host-actions'
import { resolvePluginHostWorkspace, type PluginHostWorkspace } from './plugin-view-host-workspace'

type OpenChatRequest = Extract<PluginViewRequest, { kind: 'open-chat' }>

/** The chat now shown, or null for a terminal agent, which shows no chat. */
type Shown = { chatSessionId: string | null } | 'in-another-window'
/** Why nothing opened; `interrupted` when something newer took over. */
type NotOpened = StructuredSessionOpenFailure['reason'] | 'interrupted'

/** A jump through a long history can take longer; it goes on after the plugin has its answer. */
const JUMP_REPLY_MS = 10_000
/** Kept free of the request's time, so an answer still reaches main after a slow open. */
const REPLY_RESERVE_MS = 2_000

/** `workspace.open` of an agent: the path Orca's own lists use, which reveals a closed tab, reaches a
 *  paired host, and explains its own failures to the person. */
export async function openPluginChat(request: OpenChatRequest): Promise<PluginViewReply> {
  const answerBy = Date.now() + PLUGIN_OPEN_CHAT_TIMEOUT_MS - REPLY_RESERVE_MS
  const { requestId, workspaceId, messageId } = request
  const workspace = resolvePluginHostWorkspace(workspaceId, request.wslHosts)
  const listed = 'code' in workspace ? null : workspace
  const bot = readBotsEnabled()
    ? findBotByWorkspace(readBots(), listed?.id ?? workspaceId, listed?.hostId)
    : null
  if ('code' in workspace && (workspace.hostOff || !bot)) {
    const mayComeBack =
      workspace.hostOff || (workspace.code === 'workspace_not_found' && someHostIsAway())
    return fail(requestId, mayComeBack ? PLUGIN_CHAT_RETRY_CODE : workspace.code, workspace.message)
  }
  const shown = await (bot
    ? openAgentChat(bot, listed?.id ?? workspaceId, request)
    : listed
      ? openWorkspaceAgent(listed, request)
      : 'unreachable')
  if (typeof shown === 'string' && shown !== 'in-another-window') {
    return notOpened(requestId, shown)
  }
  return {
    requestId,
    ok: true,
    ...(messageId ? { message: await messageOutcome(shown, messageId, answerBy) } : {})
  }
}

function notOpened(requestId: string, reason: NotOpened): PluginViewReply {
  switch (reason) {
    case 'gone':
    case 'unknown':
      return fail(requestId, 'chat_gone', 'no chat has this id')
    case 'workspace-missing':
      return fail(requestId, 'chat_gone', "the chat's workspace was removed")
    case 'unsupported':
      return fail(requestId, PLUGIN_CHAT_REFUSED_CODE, 'the host of this chat refuses to open it')
    case 'unreachable':
      return fail(requestId, PLUGIN_CHAT_RETRY_CODE, 'the host of this chat cannot be reached')
    case 'interrupted':
      return fail(requestId, PLUGIN_CHAT_RETRY_CODE, 'something else was opened first')
  }
}

/** A paired computer that is off can own a workspace this window does not list. */
function someHostIsAway(): boolean {
  const statuses = readAppRuntimeStatuses()
  return useAppStore
    .getState()
    .runtimeEnvironments.some(
      ({ id }) => !isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(statuses.get(id)))
    )
}

/** Runs one of the lists' own opens, which answers only whether it opened. */
async function reported(
  { sessionId }: OpenChatRequest,
  hostId: ExecutionHostId,
  open: (report: ChatOpenReport) => Promise<boolean>
): Promise<Shown | NotOpened> {
  let chatSessionId = sessionId
  let failure: NotOpened = 'interrupted'
  const opened = await open({
    shown: (shownId) => {
      chatSessionId = shownId
    },
    failed: (reason) => {
      failure = reason
    }
  })
  if (!opened) {
    return failure
  }
  return isRoomElsewhere(sessionId, hostId) ? 'in-another-window' : { chatSessionId }
}

/** A group's room opens in the window that holds it, which this one's jump can't reach. */
function isRoomElsewhere(sessionId: string, hostId: ExecutionHostId): boolean {
  if (!isBotGroupMemberSession(sessionId)) {
    return false
  }
  const room = findBotGroupRoomOfSession(readBotGroupsOnHost(hostId) ?? [], sessionId)
  const shown = selectActiveBotGroupRoomId(useAppStore.getState())
  return room !== null && shown !== (room.threadId ?? room.group.id)
}

/** One of an agent's chats, in the workspace asked for: a viewed teammate's stays in their view, and a
 *  chat another window holds opens there, taking its message along. */
async function openAgentChat(
  bot: Bot,
  workspaceId: string,
  request: OpenChatRequest
): Promise<Shown | NotOpened> {
  const { sessionId, messageId } = request
  const { hostId } = bot
  const resolved = resolveWorkspaceAction(bot, workspaceId)
  const retry = () => openPluginChat(request)
  if (!resolved.isOwnWorkspace) {
    if (resolved.target === null) {
      return 'unreachable'
    }
    return reported(request, hostId, (report) =>
      activateAiVaultStructuredSession(
        { structuredSession: { sessionId, workspaceId: resolved.workspaceId } },
        { retry, report },
        resolved.activationTarget
      )
    )
  }
  const taken = await new Promise<boolean | null>((resolve) => {
    const target = { kind: 'chat', sessionId, ...(messageId ? { itemId: messageId } : {}) } as const
    if (!routeBotOpen(bot, target, resolve)) {
      resolve(null)
    }
  })
  if (taken !== null) {
    return taken ? 'in-another-window' : 'unreachable'
  }
  return reported(request, hostId, (report) =>
    openReviewedBotChat(bot, sessionId, undefined, retry, report)
  )
}

async function openWorkspaceAgent(
  workspace: PluginHostWorkspace,
  request: OpenChatRequest
): Promise<Shown | NotOpened> {
  const { sessionId } = request
  const { hostId } = workspace
  const host = ipcOrRuntimeTargetForHostId(hostId)
  if (!host) {
    return 'unreachable'
  }
  const session = { workspaceId: workspace.id, sessionId }
  const retry = () => openPluginChat(request)
  if (isBotGroupMemberSession(sessionId)) {
    return reported(request, hostId, (report) =>
      activateAiVaultStructuredSession({ structuredSession: session }, { retry, report }, host)
    )
  }
  const result = await openDesktopStructuredSession(
    { kind: 'history', structuredSession: session },
    { target: host, retry }
  )
  switch (result.kind) {
    case 'opened':
      return { chatSessionId: result.target.sessionId }
    case 'superseded':
      return 'interrupted'
    case 'failed':
      return result.failure.reason
    case 'terminal': {
      let failure: NotOpened = 'gone'
      const focused = await focusTerminal(result.handle, terminalEnvironmentId(host, result), {
        lookupFailure: (reason) => {
          failure = reason === 'unreachable' ? 'unreachable' : 'unsupported'
          showLookupFailure(reason, undefined)
        }
      })
      return focused ? { chatSessionId: null } : failure
    }
  }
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
    targetBotLinkItemAndTell(chatSessionId, messageId, (outcome) => {
      clearTimeout(timer)
      resolve(outcome)
    })
  })
}
