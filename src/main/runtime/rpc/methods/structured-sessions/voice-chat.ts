import { randomUUID } from 'node:crypto'
import { OWNER_ACTS_FOR } from '../../../../../shared/bots/bot-acts-for'
import { botOnAgent, startBotSession } from '../../../../bots/bot-chat-session'
import { isBotSessionThreadLinked } from '../../../../bots/bot-chat-replacement'
import { isBotBackgroundRun } from '../../../../bots/bot-background-run-records'
import { chatPersonOf } from '../../../../bots/team-share/chat-tab-person'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { botHomeRoots } from '../../../../../shared/bots/bot-home-of'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createChatOrcaSessionIdResolver } from '../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { mintAgentSessionOperationId } from '../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import {
  conversationRecordReader,
  lineageLiveSession
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { publishChatTabInBackground } from '../../../session-tabs/chat/background-chat-tab-publication'
import { callerTabPerson } from '../../../../bots/team-share/teammate-rules'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import type { RpcContext } from '../../core'
import { createStructuredAgentSessionForWorktreeLazily } from './creation/structured-agent-session-create-lazy'
import {
  requireInstalledStructuredHost,
  requireStructuredSessionHost,
  structuredCallerFor
} from './creation/structured-agent-session-gate'
import { linkedVoiceChat, linkVoiceChat } from './voice-chat-links'

export type VoiceChat = {
  host: StructuredAgentSessionHost
  sessionId: string
  origin: OrcaSessionId
}

const opening = new Map<string, Promise<string>>()

/** The owner's own chat that voice was started from. */
function voiceOrigin(ctx: RpcContext, host: StructuredAgentSessionHost, sessionId: string) {
  const unavailable = () => new Error('Voice works in your own chats.')
  if (!isPersonRpcCaller(ctx) || ctx.callerScope?.kind === 'bot-share') {
    throw unavailable()
  }
  const { store } = host.deps
  const record = store.getConversation(sessionId)
  if (
    !record ||
    !isOrcaSessionId(sessionId) ||
    sessionId.startsWith('bot-group-') ||
    isBotSessionThreadLinked(ctx.runtime, sessionId)
  ) {
    throw unavailable()
  }
  const bots = ctx.runtime.bots.list()
  const person = chatPersonOf(ctx.runtime, bots, sessionId)
  const root = createChatOrcaSessionIdResolver(conversationRecordReader(store))
  const chatId = root(sessionId)
  const bot = botOfHomeWorkspace(bots, record.location.workspaceId)
  const home = bot && botHomeRoots(bot, root).get(chatId)
  if (
    person.tab !== 'owner' ||
    person.starter !== 'owner' ||
    bot?.shareViewer ||
    (home && home !== 'owner') ||
    (bot && isBotBackgroundRun(ctx.runtime.lookAround, record))
  ) {
    throw unavailable()
  }
  return { record, chatId, bot, origin: sessionId }
}

/** Voice runs on a Codex chat: the one it was started from, or a lasting one beside it. */
export async function openVoiceChat(ctx: RpcContext, selected: string): Promise<VoiceChat> {
  const host = await requireInstalledStructuredHost(ctx, selected)
  const { record, chatId, bot, origin } = voiceOrigin(ctx, host, selected)
  if (record.provider === 'codex') {
    return { host, sessionId: selected, origin }
  }
  const { workspaceId } = record.location
  const linked = async (): Promise<string> => {
    const saved = await linkedVoiceChat(chatId)
    const live = saved && lineageLiveSession(conversationRecordReader(host.deps.store), saved)
    if (live && live.provider === 'codex' && live.location.workspaceId === workspaceId) {
      if (!host.isSessionTabVisible(live.sessionId)) {
        await publishChatTabInBackground(ctx.runtime, host, live.sessionId)
      }
      return live.sessionId
    }
    // Linked first: a start cut short here is picked up by the next one, not left as a stray chat.
    const created = randomUUID()
    await linkVoiceChat(chatId, created)
    await (bot
      ? startBotSession(ctx.runtime, botOnAgent(bot, 'codex'), {
          sessionId: created,
          actsFor: { actsFor: [...OWNER_ACTS_FOR] },
          userConversationName: 'Voice'
        })
      : createBeside(ctx, workspaceId, created))
    return created
  }
  const pending = opening.get(chatId) ?? linked().finally(() => opening.delete(chatId))
  opening.set(chatId, pending)
  const sessionId = await pending
  requireStructuredSessionHost(ctx, sessionId)
  return { host, sessionId, origin }
}

async function createBeside(
  ctx: RpcContext,
  workspaceId: string,
  sessionId: string
): Promise<void> {
  const created = await createStructuredAgentSessionForWorktreeLazily({
    runtime: ctx.runtime,
    ensureHost: () => requireInstalledStructuredHost(ctx),
    caller: structuredCallerFor(ctx),
    envelope: {
      sessionId,
      clientOperationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    },
    worktree: `id:${workspaceId}`,
    agent: 'codex',
    person: callerTabPerson(ctx.callerScope),
    userConversationName: 'Voice',
    atRest: true,
    activate: false
  })
  if (!created.ok) {
    throw new Error(created.refusal.message)
  }
}
