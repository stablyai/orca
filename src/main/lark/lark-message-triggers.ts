// What a Feishu/Lark group message is to automations: its refs, who and where, and the owner's membership.
import { botLarkApps, type Bot } from '#shared/bot-types'
import {
  startHeardMessageRuns,
  type LocalMessageTriggers
} from '../local-connectors/message-triggers'
import type { LocalTriggerRef, LocalTriggerRole } from '../local-connectors/message-trigger-refs'
import type { LocalChatActionRuntime } from '../local-connectors/chat-actions'
import { resolveLarkHost } from './lark-action-context'
import {
  formatLarkChatRef,
  formatLarkMessageRef,
  formatLarkThreadRef,
  formatLarkUserRef,
  formatLarkWorkspaceRef,
  mapLarkActionError,
  parseLarkRef,
  stripNothingSent
} from './lark-action-refs'
import { resolveLarkTarget } from './lark-action-target'
import { larkChatHasMember } from './lark-chat-members'
import type { LarkAppCredential } from './lark-credential-store'
import { larkNamesAt } from './lark-mentions'
import { findLarkGroupThread, larkConversationExternalId } from './lark-message-text'
import { isLateLarkMessageGone } from './lark-recalled-message'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

/** A person's group message that asked the bot nothing. */
export type LarkUnaskedMessage = {
  app: LarkAppCredential
  bot: Bot
  event: LarkInboundMessageEvent
  text: string
}

/** The thread it is in, or the one a run's answer to it starts. */
export function larkUnaskedThreadId(
  stateStore: LarkStateStore,
  event: LarkInboundMessageEvent
): string {
  return (
    findLarkGroupThread(stateStore, event)?.threadId ??
    event.threadId ??
    event.rootId ??
    event.messageId
  )
}

export async function startLarkMessageRuns(
  deps: {
    triggers: LocalMessageTriggers
    client: LarkRestClient
    stateStore: LarkStateStore
    placeName: (externalId: string, chatId: string) => Promise<string | null>
    hasChat: (externalId: string) => boolean
    now: () => number
  },
  { app, bot, event, text }: LarkUnaskedMessage
): Promise<void> {
  const { client, stateStore } = deps
  const { appId, ownerOpenId } = app
  const { chatId, messageId, senderOpenId, rootId } = event
  const threadId = larkUnaskedThreadId(stateStore, event)
  const externalId = larkConversationExternalId(appId, threadId)
  const threadRef = formatLarkThreadRef(appId, chatId, threadId)
  const threadIds = new Set([threadId, event.threadId, rootId ?? messageId])
  await startHeardMessageRuns(
    deps.triggers,
    bot,
    {
      source: 'lark',
      placeRefs: [formatLarkChatRef(appId, chatId), formatLarkWorkspaceRef(appId)],
      threadRefs: [...threadIds].flatMap((id) =>
        id ? [formatLarkThreadRef(appId, chatId, id)] : []
      ),
      isReply: Boolean(rootId || event.parentId),
      authorId: senderOpenId,
      authorRef: formatLarkUserRef(appId, senderOpenId),
      peopleRefs: formatLarkUserRef(appId, ''),
      key: `${chatId}:${messageId}`,
      threadRef,
      messageRef: formatLarkMessageRef(appId, chatId, messageId, event.threadId),
      externalId,
      occurredAt: Number(event.createTime) || deps.now(),
      text
    },
    {
      ownerIsInGroup: async () =>
        ownerOpenId !== undefined &&
        (ownerOpenId === senderOpenId || (await larkChatHasMember(client, chatId, ownerOpenId))),
      isGone: () => isLateLarkMessageGone(client, event, deps.now()),
      names: async () => {
        const [people, place] = await Promise.all([
          larkNamesAt(client, { chatId }),
          deps.placeName(externalId, chatId).catch(() => null)
        ])
        const actor = people.get(senderOpenId)
        return { ...(actor ? { actor } : {}), ...(place ? { place } : {}) }
      },
      threadHasChat: () => deps.hasChat(externalId),
      openThread: () =>
        stateStore.upsertThread({
          appId,
          threadId,
          rootMessageId: rootId ?? messageId,
          latestMessageId: messageId,
          chatId,
          botId: bot.id,
          ...(stateStore.findThread(appId, { threadId }) ? {} : { openedByRun: true as const }),
          now: deps.now()
        })
    }
  )
}

const OPEN_ID = /^ou_\w+$/

/** A group, thread or person of a rule, by name or ref, as its ref. */
export async function larkTriggerRef(
  runtime: LocalChatActionRuntime,
  bot: Bot,
  role: LocalTriggerRole,
  written: string
): Promise<LocalTriggerRef> {
  const [app, ...otherApps] = botLarkApps(bot)
  // An open_id is a person in one app, so with several it can't say whose it is.
  if (role === 'person' && OPEN_ID.test(written) && app && otherApps.length === 0) {
    return { value: formatLarkUserRef(app.appId, written) }
  }
  const host = await resolveLarkHost(runtime)
  if (!host) {
    throw new Error("Feishu / Lark isn't running on this computer. Try again in a moment.")
  }
  const target = await resolveLarkTarget(host, bot, written)
  if ('refusal' in target) {
    throw new Error(stripNothingSent(target.refusal.message))
  }
  const { dest } = target
  const client = host.getRestClient(dest.appId)
  if (!client || !botLarkApps(bot).some((app) => app.appId === dest.appId)) {
    throw new Error(`"${written}" is in a Feishu / Lark app that isn't connected to this bot.`)
  }
  if (role === 'person' && dest.kind === 'user') {
    return {
      value: formatLarkUserRef(dest.appId, dest.openId),
      name: parseLarkRef(written) ? undefined : written.replace(/^@/, '').trim()
    }
  }
  if (role === 'place' && dest.kind === 'workspace') {
    return { value: formatLarkWorkspaceRef(dest.appId) }
  }
  const threadId =
    dest.kind === 'thread'
      ? dest.threadId
      : dest.kind === 'message'
        ? (dest.threadId ?? dest.messageId)
        : undefined
  if (
    'chatId' in dest &&
    (role === 'place' ? dest.kind === 'chat' : role === 'subject' && threadId)
  ) {
    const chat = await client.getChat(dest.chatId).catch((error: unknown) => {
      const refused = mapLarkActionError(error, { verb: 'read', label: `"${written}"` })
      throw new Error(stripNothingSent(refused.message))
    })
    return {
      value: threadId
        ? formatLarkThreadRef(dest.appId, dest.chatId, threadId)
        : formatLarkChatRef(dest.appId, dest.chatId),
      ...(chat ? { name: chat.name } : {})
    }
  }
  const wanted = {
    place: 'in= takes a group',
    subject: 'subject= takes one thread',
    person: 'from= and except= take people'
  }
  throw new Error(
    `${wanted[role]} by its name or a ref from \`orca lark find\` or \`read\`, not "${written}".`
  )
}
