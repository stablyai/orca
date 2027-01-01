// `bots.reload`: cleanly retires a bot's idle warm child process(es) (or defers while busy) for authorized callers.
import type { Bot } from '#shared/bot-types'
import { BotReload, type BotReloadParams } from '#shared/rpc-contract/bots-params'
import { botOfToken } from '../../../../../bots/access/bot-of-caller'
import { LOOK_AROUND_REFUSAL } from '../../../../../bots/bot-look-around-policy'
import { reloadBotChats } from '../../../../../bots/chats/bot-reload'
import { botOfSession } from '../../../../../bots/chats/bot-session-tabs'
import { botShareScopeOf } from '../../../../../bots/team-share/bot-share-chats'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../../../agent-session/installation/structured-agent-session-host-refusal'
import { getActiveRpcAgentSessionId } from '../../../callers/active-call'
import { isAgentRpcCaller } from '../../../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError, notShared, type RpcContext } from '../../../core'
import { botById, botNamed, namedOrCallerBot } from '../access/caller-bot'
import { fromOwnersTerminal, turnAskedByOwner } from '../access/owner-turn'
import { readBotWriteTurn } from '../access/write-turn'
import { ownBotChat } from '../items/items-caller'

const RELOAD_REFUSAL =
  'Only the owner or an authorized bot setup chat acting on the owner’s request can reload this bot.'

async function assertReloadAuthorized(
  context: RpcContext,
  targetBot: Bot,
  params: Pick<BotReloadParams, 'callerSessionId' | 'botToken'>
): Promise<void> {
  if (botShareScopeOf(context) || context.plugin !== undefined) {
    throw new InvalidArgumentError(RELOAD_REFUSAL)
  }
  if (!isAgentRpcCaller(context.caller)) {
    return
  }
  // Paired owner CLI (`--environment <server>`): teammate callers are already refused above and at dispatch.
  if (context.pairedDeviceId !== undefined) {
    return
  }
  const { runtime } = context
  const envSessionId =
    context.orchestrationCompatibilityEvidence?.agentSessionId ?? getActiveRpcAgentSessionId()
  const sessionId = envSessionId ?? params.callerSessionId
  if (!params.botToken && !sessionId) {
    if (!(await fromOwnersTerminal(context))) {
      throw new InvalidArgumentError(RELOAD_REFUSAL)
    }
    return
  }
  const lookAround = runtime.parts.bots.lookAround
  if (
    sessionId &&
    lookAround &&
    (lookAround.botOfLook(sessionId) !== null || lookAround.botOfTidyUp(sessionId) !== null)
  ) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }
  if (!sessionId) {
    throw new InvalidArgumentError(RELOAD_REFUSAL)
  }
  if (params.botToken) {
    const tokenMatch = botOfToken(runtime, params.botToken, undefined)
    const sessionBot = botOfSession(runtime.parts.bots.records, sessionId)
    if (tokenMatch.kind !== 'bot' || !sessionBot || tokenMatch.bot.id !== sessionBot.id) {
      throw new InvalidArgumentError(RELOAD_REFUSAL)
    }
  }
  if (!ownBotChat(runtime, sessionId)) {
    throw new InvalidArgumentError(RELOAD_REFUSAL)
  }
  const asking = await readBotWriteTurn(runtime, sessionId, undefined)
  if (!asking || !turnAskedByOwner(asking.turn, null)) {
    throw new InvalidArgumentError(RELOAD_REFUSAL)
  }
  const callerBot = asking.bot
  const authorizedTarget =
    callerBot.id === targetBot.id ||
    callerBot.acceptedOffers?.some((entry) => entry.botId === targetBot.id) === true
  if (!authorizedTarget) {
    throw new InvalidArgumentError(RELOAD_REFUSAL)
  }
}

export const BOT_RELOAD_METHOD = defineMethod({
  name: 'bots.reload',
  ...notShared('workspace'),
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: BotReload,
  handler: async (params, context) => {
    const { runtime } = context
    runtime.parts.bots.records.assertEnabled()
    await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
      runtime.parts.chatHost.ensureStructuredAgentSessionHost()
    )
    const targetBot = params.botId
      ? botById(context, params.botId)
      : params.bot
        ? botNamed(runtime, params.bot)
        : namedOrCallerBot(params, context).bot
    await assertReloadAuthorized(context, targetBot, params)
    return reloadBotChats(runtime, targetBot, params.chatId)
  }
})
