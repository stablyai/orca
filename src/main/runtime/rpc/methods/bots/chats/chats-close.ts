// `bots.chats.close`: `orca bot chats close`, for one or many of a bot's chats.
import { parseOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { BOT_CHAT_ID_PREFIX, type BotChatCloseOutcome } from '#shared/bots/chats/bot-chat-row'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { BotChatsClose } from '#shared/rpc-contract/bots-params'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { closeBotChatOnRequest } from '../../../../../bots/chats/bot-chat-close-request'
import { LOOK_AROUND_REFUSAL } from '../../../../../bots/bot-look-around-policy'
import { chatPersonOf } from '../../../../../bots/team-share/chat-tab-person'
import { dispatchStarterOf } from '../../../../../bots/team-share/dispatch-starter'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../../../agent-session/installation/structured-agent-session-host-refusal'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../../core'
import { botNamed, namedOrCallerBot } from '../access/caller-bot'

/** Whether the call does the owner's work: their Orca or terminal, or a chat or worker started for them. */
function callsForOwner(context: RpcContext, askingChatId: string | undefined): boolean {
  const { runtime } = context
  const bots = runtime.parts.bots.records.list()
  const { terminalHandle: handle, paneKey } = context.orchestrationCompatibilityEvidence ?? {}
  const caller = handle
    ? { kind: 'terminal' as const, handle, ...(paneKey ? { paneKey } : {}) }
    : { kind: 'system' as const }
  // A teammate's terminal is theirs whatever chat its agent reports.
  return (
    dispatchStarterOf(runtime, bots, caller, context.callerScope) === 'owner' &&
    (!askingChatId || chatPersonOf(runtime, bots, askingChatId).starter === 'owner')
  )
}

// A viewer's live work or a later dispatch can keep a row visible. Report the local
// worktrees created here, without changing their ownership or guessing the viewer's state.
async function includeUnpinnedWorktrees(
  { parts }: RpcContext['runtime'],
  bot: Bot,
  chats: BotChatCloseOutcome[]
): Promise<void> {
  const closed = chats.flatMap((chat) =>
    chat.status === 'closed' || chat.status === 'tab-closed' ? [chat] : []
  )
  if (!closed.length) {
    return
  }
  const installationId = await parts.host.readStoreInstallationId()
  if (!installationId) {
    return
  }
  const store = parts.host.requireStore()
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const rootOf = createChatOrcaSessionIdResolver()
  const byRoot = new Map(closed.map((chat) => [rootOf(chat.chatId), chat]))
  for (const edge of Object.values(store.getAllWorkspaceLineage())) {
    if (edge.parentWorkspaceKey !== home) {
      continue
    }
    const child = parseWorkspaceKey(edge.childWorkspaceKey)
    if (child?.type !== 'worktree') {
      continue
    }
    const meta = store.peekWorktreeMetaForHost(child.worktreeId, LOCAL_EXECUTION_HOST_ID)
    const owner = meta?.botOwner
    if (
      !meta ||
      meta.isArchived ||
      meta.isPinned ||
      (edge.childInstanceId && edge.childInstanceId !== meta.instanceId) ||
      owner?.how !== 'created' ||
      owner.released ||
      owner.placement === 'top-level' ||
      owner.installationId !== installationId ||
      owner.botId !== bot.id ||
      !owner.originChatSessionId
    ) {
      continue
    }
    const chat = byRoot.get(rootOf(owner.originChatSessionId))
    if (chat) {
      chat.unpinnedWorktreeIds ??= []
      chat.unpinnedWorktreeIds.push(child.worktreeId)
    }
  }
}

export const BOT_CHATS_CLOSE_METHOD = defineMethod({
  name: 'bots.chats.close',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotChatsClose,
  handler: async (params, context) => {
    const { runtime } = context
    // A paired computer cannot say whether its own caller is the owner or a teammate.
    if (context.pairedDeviceId !== undefined) {
      throw new InvalidArgumentError('Run this on the computer the bot lives on.')
    }
    const asking = params.callerSessionId
    if (asking && runtime.parts.bots.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    // The asking chat's bot and person are read from the chat host's records.
    await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    )
    if (!callsForOwner(context, asking)) {
      throw new InvalidArgumentError("Only the owner's own bots and terminals close chats.")
    }
    const bot = params.bot ? botNamed(runtime, params.bot) : namedOrCallerBot(params, context).bot
    const chats: BotChatCloseOutcome[] = []
    for (const raw of params.chatIds) {
      const id = raw.trim()
      const bare = id.startsWith(BOT_CHAT_ID_PREFIX) ? id.slice(BOT_CHAT_ID_PREFIX.length) : id
      const chatId = parseOrcaSessionAddress(bare) ?? bare
      chats.push(await closeBotChatOnRequest(runtime, bot, chatId, asking))
    }
    // An unavailable workspace store must not turn an already completed close into a failure.
    await includeUnpinnedWorktrees(runtime, bot, chats).catch(() => undefined)
    return { bot: bot.name, chats }
  }
})
