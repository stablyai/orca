// Host RPC methods for native `orca lark chats|read|post|react` bot CLI verbs.
import {
  LarkChatsParams,
  LarkPostParams,
  LarkReactParams,
  LarkReadParams
} from '../../../../../shared/rpc-contract/connectors/lark-cli-params'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { BOT_TOKEN_ENDED, botOfCaller, botOfToken } from '../../../../bots/bot-of-caller'
import { sameSession } from '../../../../bots/bot-turn-for'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../../../../bots/bot-look-around-policy'
import {
  fetchLarkMessageLocation,
  listLarkCliChats,
  postLarkCliMessage,
  reactLarkCliMessage,
  readLarkCliMessages,
  type LarkCliActionContext
} from '../../../../lark/lark-cli-actions'
import type { LarkHostService } from '../../../../lark/lark-host-service'
import { parseLarkConversationExternalId } from '../../../../lark/lark-message-text'
import { larkConnectorOn } from '../../../../lark/lark-switch'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'

type LarkCallerInput = {
  callerSessionId?: string
  botToken?: string
  botId?: string
  appId?: string
}

type ResolvedLarkCaller = {
  action: LarkCliActionContext
  host: LarkHostService
  verifiedSessionId?: string
}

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

  // Bind session authority strictly to the host-verified orchestrationCaller, never raw request params.
  const verifiedSessionId =
    pairedDeviceId === undefined
      ? sessionCallerOf(context.orchestrationCaller)?.sessionId
      : undefined
  if (
    pairedDeviceId === undefined &&
    params.callerSessionId !== undefined &&
    (!verifiedSessionId || !sameSession(params.callerSessionId, verifiedSessionId))
  ) {
    throw new InvalidArgumentError('Caller session could not be verified.')
  }

  if (verifiedSessionId) {
    if (runtime.lookAround.botOfTidyUp(verifiedSessionId)) {
      throw new InvalidArgumentError(REPLY_ONLY_REFUSAL)
    }
    if (kind === 'write' && runtime.lookAround.botOfLook(verifiedSessionId)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
  }

  const sessionBot = botOfCaller(runtime, verifiedSessionId, pairedDeviceId)
  if (tokenBot && sessionBot && tokenBot.id !== sessionBot.id) {
    throw new InvalidArgumentError('A bot can only use its own Feishu / Lark app.')
  }
  const callerBot = tokenBot ?? sessionBot
  if (callerBot && params.botId && params.botId !== callerBot.id) {
    throw new InvalidArgumentError('A bot can only use its own Feishu / Lark app.')
  }

  const bot =
    callerBot ??
    (params.botId ? runtime.bots.list().find((entry) => entry.id === params.botId) : null)
  if (!bot) {
    throw new InvalidArgumentError(
      params.botId ? 'bot_not_found' : "Run this from a bot's chat, or name the bot with --bot."
    )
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

const WAKING_CONVERSATION_REFUSAL =
  'To answer the Feishu / Lark conversation that woke you, use `orca bot reply` instead.'

/** Prevents duplicate posts into the Feishu / Lark conversation that woke this run. */
async function assertNotWakingLarkConversation(
  resolved: ResolvedLarkCaller,
  context: RpcContext,
  target: string
): Promise<void> {
  if (!resolved.verifiedSessionId) {
    return
  }
  const replyTarget = context.runtime
    .getExternalConversationSeam()
    ?.replyTarget(chatPaneKey(resolved.verifiedSessionId))
  if (!replyTarget || replyTarget.key.source !== 'lark') {
    return
  }
  const parsed = parseLarkConversationExternalId(replyTarget.key.externalId)
  if (!parsed || parsed.appId !== resolved.action.appId) {
    return
  }
  if (target === parsed.containerId) {
    throw new InvalidArgumentError(WAKING_CONVERSATION_REFUSAL)
  }
  if (!target.startsWith('om_')) {
    return
  }
  const threadRoot = resolved.host.stateStore.findThread(resolved.action.appId, {
    threadId: parsed.containerId
  })?.rootMessageId
  if (threadRoot === target) {
    throw new InvalidArgumentError(WAKING_CONVERSATION_REFUSAL)
  }
  // Resolve the target message's chat/thread so DM replies and non-root thread replies cannot bypass the guard.
  const location = await fetchLarkMessageLocation(resolved.action.client, target)
  if (!location) {
    return
  }
  const matchesDmChat =
    parsed.containerId.startsWith('oc_') && location.chatId === parsed.containerId
  const matchesThread =
    parsed.containerId.startsWith('omt_') &&
    (location.threadId === parsed.containerId ||
      (threadRoot !== undefined && location.rootId === threadRoot))
  const matchesRootFallback =
    parsed.containerId.startsWith('om_') && location.rootId === parsed.containerId
  if (matchesDmChat || matchesThread || matchesRootFallback) {
    throw new InvalidArgumentError(WAKING_CONVERSATION_REFUSAL)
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
      await assertNotWakingLarkConversation(resolved, context, params.target)
      return postLarkCliMessage(resolved.action, {
        target: params.target,
        text: params.text,
        inThread: params.inThread,
        format: params.format,
        postId: params.postId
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
