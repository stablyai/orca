// Shared proactive "post first to owner" delivery over the desktop reply outbox.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import {
  wakeReplyDrainers,
  type ReplyDrainers
} from '../external-conversations/connector-replies-filled'
import {
  enqueueLocalPostRow,
  localReplyAccount
} from '../external-conversations/local-connector-replies'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ChatHostRuntime } from '../runtime/session-tabs/chat/structured-chat-host-contract'
import type { OwnerPlaceTarget } from './admission'

export type PostToOwnerResult =
  | { ok: true; target: OwnerPlaceTarget }
  | { ok: false; reason: 'no_owner_connector' | 'reply_not_saved'; message: string }

export type PostToOwnerInput = {
  botId: string
  postId: string
  text: string
  sessionId?: string
}

type LazyHost<THost> = { startIfConfigured(): Promise<THost | null> } | null | undefined
/** `opens`: also a chat of two that is not there yet. */
type PluginOwnerPlaceHost = {
  ownerPlace(botId: string, opens?: boolean): Promise<OwnerPlaceTarget | null>
}
type OwnerPlaceHost = { ownerPlace(botId: string): Promise<OwnerPlaceTarget | null> }

/** The apps on this host that can name the owner's own conversation. */
export type OwnerPlaceRuntime = ReplyDrainers & {
  parts: {
    bots: {
      larkHost?: (OwnerPlaceHost & { repliesFilled(): void }) | null
      larkHostLifecycle?: LazyHost<OwnerPlaceHost>
      telegramHost?: (OwnerPlaceHost & { repliesFilled(): void }) | null
      telegramHostLifecycle?: LazyHost<OwnerPlaceHost>
      wecomHost?: (OwnerPlaceHost & { repliesFilled(): void }) | null
      wecomHostLifecycle?: LazyHost<OwnerPlaceHost>
      imessageHost?: (OwnerPlaceHost & { repliesFilled(): void }) | null
      /** Chat apps of plugins. */
      chatAppHostLifecycle?: (PluginOwnerPlaceHost & { repliesFilled(): void }) | null
    }
  }
}

export type PostToOwnerRuntime = OwnerPlaceRuntime & ChatHostRuntime

async function resolveRuntimeJournal(
  runtime: ChatHostRuntime
): Promise<ConnectorReplyJournal | null> {
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  return getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null
}

async function hostOwnerPlace(
  host: OwnerPlaceHost | null | undefined,
  lifecycle: LazyHost<OwnerPlaceHost>,
  botId: string
): Promise<OwnerPlaceTarget | null> {
  const resolved = host ?? (await lifecycle?.startIfConfigured().catch(() => null))
  return resolved ? resolved.ownerPlace(botId) : null
}

/** Where a post to the bot's owner goes: the most recently used paired DM, or null when none is connected. */
export async function ownerPostTarget(
  runtime: OwnerPlaceRuntime,
  botId: string
): Promise<OwnerPlaceTarget | null> {
  const { bots } = runtime.parts
  const places = (
    await Promise.all([
      hostOwnerPlace(bots.larkHost, bots.larkHostLifecycle, botId),
      hostOwnerPlace(bots.telegramHost, bots.telegramHostLifecycle, botId),
      hostOwnerPlace(bots.wecomHost, bots.wecomHostLifecycle, botId),
      bots.imessageHost ? bots.imessageHost.ownerPlace(botId) : null,
      // A plugin in trouble holds back no post to another app.
      bots.chatAppHostLifecycle?.ownerPlace(botId).catch(() => null) ?? null
    ])
  ).filter((target): target is OwnerPlaceTarget => target !== null)
  return places.length === 0
    ? null
    : places.reduce((best, next) => (next.lastUsedAt > best.lastUsedAt ? next : best))
}

/** Enqueues one durable outbox row to the bot's `ownerPostTarget`. */
export async function postToOwner(
  runtime: PostToOwnerRuntime,
  input: PostToOwnerInput
): Promise<PostToOwnerResult> {
  const target =
    (await ownerPostTarget(runtime, input.botId)) ??
    (await runtime.parts.bots.chatAppHostLifecycle
      ?.ownerPlace(input.botId, true)
      .catch(() => null)) ??
    null
  if (!target) {
    return {
      ok: false,
      reason: 'no_owner_connector',
      message:
        'No paired Feishu, Telegram, WeCom or iMessage owner DM is connected for this bot on this host.'
    }
  }
  const saved = await enqueueLocalConversationPost(runtime, {
    conversation: { source: target.source, externalId: target.externalId },
    postId: input.postId,
    text: input.text,
    sessionId: input.sessionId ?? `post:${input.botId}`
  })
  return saved
    ? { ok: true, target }
    : {
        ok: false,
        reason: 'reply_not_saved',
        message: 'Nothing was posted: the reply could not be saved.'
      }
}

/** Enqueues one proactive post to an already-addressed desktop conversation over the same durable outbox. */
export async function enqueueLocalConversationPost(
  runtime: PostToOwnerRuntime,
  input: {
    conversation: { source: string; externalId: string }
    postId: string
    text: string
    sessionId?: string
  }
): Promise<boolean> {
  const account = localReplyAccount(input.conversation)
  if (!account) {
    return false
  }
  let saved = false
  try {
    saved = await enqueueLocalPostRow(await resolveRuntimeJournal(runtime), {
      account,
      postId: input.postId,
      conversation: input.conversation,
      sessionId: input.sessionId ?? `post:${input.conversation.externalId}`,
      text: input.text
    })
  } catch (error) {
    console.warn('[connector] could not save proactive post', error)
  }
  if (saved) {
    wakeReplyDrainers(runtime)
  }
  return saved
}
