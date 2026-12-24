import { isBotSessionThreadLinked } from '../../../../bots/bot-chat-replacement'
import { isBotBackgroundRun } from '../../../../bots/bot-background-run-records'
import { chatPersonOf } from '../../../../bots/team-share/chat-tab-person'
import { isOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { botOfHomeWorkspace } from '../../../../../shared/bots/bot-homes'
import { botHomeRoots } from '../../../../../shared/bots/bot-home-of'
import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { createChatOrcaSessionIdResolver } from '../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { conversationRecordReader } from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { isPersonRpcCaller } from '../../callers/rpc-caller-identity'
import type { RpcContext } from '../../core'
import { requireInstalledStructuredHost } from './creation/structured-agent-session-gate'

export type VoiceChat = {
  host: StructuredAgentSessionHost
  sessionId: string
}

/** Only the owner's own chats take calls. */
function requireOwnChat(ctx: RpcContext, host: StructuredAgentSessionHost, sessionId: string) {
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
  return record
}

/** A call runs on the Codex chat it was started from. */
export async function openVoiceChat(ctx: RpcContext, sessionId: string): Promise<VoiceChat> {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  if (requireOwnChat(ctx, host, sessionId).provider !== 'codex') {
    throw new Error('Voice works in Codex chats.')
  }
  return { host, sessionId }
}
