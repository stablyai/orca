// Host RPC methods for native `orca lark chats|read|post|react` bot CLI verbs.
import {
  LarkChatsParams,
  LarkPostParams,
  LarkReactParams,
  LarkReadParams
} from '../../../../../shared/rpc-contract/connectors/lark-cli-params'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { BOT_TOKEN_ENDED, botOfCaller, botOfToken } from '../../../../bots/bot-of-caller'
import { botTurnFor } from '../../../../bots/bot-turn-for'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../../../../bots/bot-look-around-policy'
import {
  fetchLarkMessageLocation,
  listLarkCliChats,
  postLarkCliMessage,
  reactLarkCliMessage,
  readLarkCliMessages,
  resolveLarkPostDestination,
  type LarkCliActionContext,
  type LarkPostDestination
} from '../../../../lark/lark-cli-actions'
import type { LarkHostService } from '../../../../lark/lark-host-service'
import { parseLarkConversationExternalId } from '../../../../lark/lark-message-text'
import { larkConnectorOn } from '../../../../lark/lark-switch'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'

type LarkCallerInput = {
  botToken?: string
  appId?: string
}

type ResolvedLarkCaller = {
  action: LarkCliActionContext
  host: LarkHostService
  verifiedSessionId: string
}

const NOT_A_BOT_SESSION =
  "This isn't a bot's chat. `orca lark` acts as a bot: run it from a bot's chat or one of its automation runs."
const OWNER_TURN_REQUIRED =
  'Only turns acting for the bot owner can use `orca lark`; answer the conversation that woke you with `orca bot reply` instead.'
const WAKING_CONVERSATION_REFUSAL =
  'To answer the Feishu / Lark conversation that woke you, use `orca bot reply` instead.'
const UNVERIFIED_MESSAGE_DESTINATION =
  'Could not verify which Feishu / Lark conversation that message belongs to; refusing to post while replying to a Feishu / Lark conversation.'

async function resolveLarkHost(context: RpcContext): Promise<LarkHostService | null> {
  if (context.runtime.larkHost) {
    return context.runtime.larkHost
  }
  return (await context.runtime.larkHostLifecycle?.startIfConfigured().catch(() => null)) ?? null
}

async function resolveLarkCaller(
  params: LarkCallerInput,
  context: RpcContext,
  kind: 'read' | 'write'
): Promise<ResolvedLarkCaller> {
  if (!larkConnectorOn()) {
    throw new InvalidArgumentError('Feishu / Lark connector is disabled on this host.')
  }
  const { runtime, pairedDeviceId } = context
  runtime.bots.assertEnabled()

  const tokenCaller = botOfToken(runtime, params.botToken, pairedDeviceId)
  if (tokenCaller.kind === 'ended') {
    throw new InvalidArgumentError(BOT_TOKEN_ENDED)
  }
  const tokenBot = tokenCaller.kind === 'bot' ? tokenCaller.bot : null

  // Require a host-verified bot session so run context (look-around, tidy-up, waking thread) is always enforced.
  const verifiedSessionId =
    pairedDeviceId === undefined
      ? sessionCallerOf(context.orchestrationCaller)?.sessionId
      : undefined
  if (!verifiedSessionId) {
    throw new InvalidArgumentError(NOT_A_BOT_SESSION)
  }

  if (runtime.lookAround.botOfTidyUp(verifiedSessionId)) {
    throw new InvalidArgumentError(REPLY_ONLY_REFUSAL)
  }
  if (kind === 'write' && runtime.lookAround.botOfLook(verifiedSessionId)) {
    throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
  }

  const sessionBot = botOfCaller(runtime, verifiedSessionId, pairedDeviceId)
  if (tokenBot && sessionBot && tokenBot.id !== sessionBot.id) {
    throw new InvalidArgumentError('A bot can only use its own Feishu / Lark app.')
  }
  const bot = sessionBot
  if (!bot) {
    throw new InvalidArgumentError(NOT_A_BOT_SESSION)
  }

  // Only owner-acting turns may use outbound Lark CLI authority; invited members can only receive replies via `orca bot reply`.
  const turnFor = await botTurnFor(runtime, verifiedSessionId, { verifiedSessionId })
  if (turnFor !== 'owner') {
    throw new InvalidArgumentError(OWNER_TURN_REQUIRED)
  }

  const host = await resolveLarkHost(context)
  if (!host) {
    throw new InvalidArgumentError(
      `Bot "${bot.name}" has no Feishu / Lark app connected on this host.`
    )
  }

  const apps = await host.listAppStates(bot.id)
  if (apps.length === 0) {
    throw new InvalidArgumentError(
      `Bot "${bot.name}" has no Feishu / Lark app connected on this host.`
    )
  }

  const selected = params.appId
    ? apps.find((entry) => entry.appId === params.appId)
    : apps.length === 1
      ? apps[0]
      : undefined
  if (params.appId && !selected) {
    throw new InvalidArgumentError(
      `Feishu / Lark app ${params.appId} is not connected to bot "${bot.name}".`
    )
  }
  if (!params.appId && apps.length > 1) {
    const ids = apps.map((entry) => entry.appId).join(', ')
    throw new InvalidArgumentError(
      `Bot "${bot.name}" has multiple Feishu / Lark apps connected; pass --app-id <app-id> (${ids}).`
    )
  }

  const client = selected ? host.getRestClient(selected.appId) : null
  if (!selected || !client) {
    throw new InvalidArgumentError(
      `Feishu / Lark app ${selected?.appId ?? ''} is not connected on this host.`
    )
  }

  return {
    host,
    verifiedSessionId,
    action: {
      client,
      stateStore: host.stateStore,
      appId: selected.appId,
      botName: bot.name,
      ...(selected.botOpenId ? { botOpenId: selected.botOpenId } : {})
    }
  }
}

/** Prevents duplicate posts into the Feishu / Lark conversation that woke this run (across all of the bot's apps). */
async function assertNotWakingLarkConversation(
  resolved: ResolvedLarkCaller,
  context: RpcContext,
  destination: LarkPostDestination
): Promise<void> {
  const replyTarget = context.runtime
    .getExternalConversationSeam()
    ?.replyTarget(chatPaneKey(resolved.verifiedSessionId))
  if (!replyTarget || replyTarget.key.source !== 'lark') {
    return
  }
  const parsed = parseLarkConversationExternalId(replyTarget.key.externalId)
  if (!parsed) {
    return
  }
  const wakingThread = resolved.host.stateStore.findThread(parsed.appId, {
    threadId: parsed.containerId
  })
  const wakingRoot = wakingThread?.rootMessageId
  if (destination.kind === 'chat') {
    if (destination.chatId === parsed.containerId) {
      throw new InvalidArgumentError(WAKING_CONVERSATION_REFUSAL)
    }
    return
  }
  if (
    destination.threadId === parsed.containerId ||
    destination.messageId === parsed.containerId ||
    (wakingRoot !== undefined && destination.messageId === wakingRoot)
  ) {
    throw new InvalidArgumentError(WAKING_CONVERSATION_REFUSAL)
  }
  const location = await fetchLarkMessageLocation(resolved.action.client, destination.messageId)
  if (!location) {
    throw new InvalidArgumentError(UNVERIFIED_MESSAGE_DESTINATION)
  }
  if (parsed.containerId.startsWith('oc_')) {
    if (!location.chatId) {
      throw new InvalidArgumentError(UNVERIFIED_MESSAGE_DESTINATION)
    }
    if (location.chatId === parsed.containerId) {
      throw new InvalidArgumentError(WAKING_CONVERSATION_REFUSAL)
    }
    return
  }
  if (parsed.containerId.startsWith('omt_')) {
    if (
      location.threadId === parsed.containerId ||
      (wakingRoot !== undefined && location.rootId === wakingRoot)
    ) {
      throw new InvalidArgumentError(WAKING_CONVERSATION_REFUSAL)
    }
    const provablyOtherChat =
      wakingThread?.chatId !== undefined &&
      location.chatId !== undefined &&
      location.chatId !== wakingThread.chatId
    const provablyOtherThread =
      location.threadId !== undefined && location.threadId !== parsed.containerId
    const provablyOtherRoot =
      wakingRoot !== undefined && location.rootId !== undefined && location.rootId !== wakingRoot
    if (!provablyOtherChat && !provablyOtherThread && !provablyOtherRoot) {
      throw new InvalidArgumentError(UNVERIFIED_MESSAGE_DESTINATION)
    }
    return
  }
  if (parsed.containerId.startsWith('om_')) {
    if (location.rootId === parsed.containerId) {
      throw new InvalidArgumentError(WAKING_CONVERSATION_REFUSAL)
    }
    if (!location.chatId && !location.rootId) {
      throw new InvalidArgumentError(UNVERIFIED_MESSAGE_DESTINATION)
    }
  }
}

export const LARK_CLI_METHODS = [
  defineMethod({
    name: 'lark.chats',
    permission: 'workspace',
    share: 'not-shared',
    params: LarkChatsParams,
    handler: async (params, context) => {
      const { action } = await resolveLarkCaller(params, context, 'read')
      return listLarkCliChats(action, params.limit)
    }
  }),
  defineMethod({
    name: 'lark.read',
    permission: 'workspace',
    share: 'not-shared',
    params: LarkReadParams,
    handler: async (params, context) => {
      const { action } = await resolveLarkCaller(params, context, 'read')
      return readLarkCliMessages(action, params.target, params.limit)
    }
  }),
  defineMethod({
    name: 'lark.post',
    permission: 'workspace',
    share: 'not-shared',
    params: LarkPostParams,
    handler: async (params, context) => {
      if (params.inThread && params.target.startsWith('oc_')) {
        throw new InvalidArgumentError(
          '--in-thread only applies when replying to a message id (om_...) or thread id (omt_...).'
        )
      }
      const resolved = await resolveLarkCaller(params, context, 'write')
      const destination = await resolveLarkPostDestination(
        resolved.action,
        params.target,
        params.inThread
      )
      await assertNotWakingLarkConversation(resolved, context, destination)
      return postLarkCliMessage(resolved.action, {
        target: params.target,
        text: params.text,
        inThread: params.inThread,
        format: params.format,
        postId: params.postId,
        destination
      })
    }
  }),
  defineMethod({
    name: 'lark.react',
    permission: 'workspace',
    share: 'not-shared',
    params: LarkReactParams,
    handler: async (params, context) => {
      const { action } = await resolveLarkCaller(params, context, 'write')
      return reactLarkCliMessage(action, params.messageId, params.emoji)
    }
  })
] as const
