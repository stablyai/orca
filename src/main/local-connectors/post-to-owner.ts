// Shared proactive "post first to owner" delivery over the desktop reply outbox (design step 7).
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
import type { OwnerPlaceTarget } from './chat-adapter'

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
type OwnerPlaceHost = { ownerPlace(botId: string): Promise<OwnerPlaceTarget | null> }

export type PostToOwnerRuntime = ReplyDrainers & {
  larkHost?: (OwnerPlaceHost & { repliesFilled(): void }) | null
  larkHostLifecycle?: LazyHost<OwnerPlaceHost>
  telegramHost?: (OwnerPlaceHost & { repliesFilled(): void }) | null
  telegramHostLifecycle?: LazyHost<OwnerPlaceHost>
  imessageHost?: (OwnerPlaceHost & { repliesFilled(): void }) | null
  ensureStructuredAgentSessionHost?: () => Promise<unknown>
}

async function resolveRuntimeJournal(
  runtime: Pick<PostToOwnerRuntime, 'ensureStructuredAgentSessionHost'>
): Promise<ConnectorReplyJournal | null> {
  const current = getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null
  if (current) {
    return current
  }
  await runtime.ensureStructuredAgentSessionHost?.().catch(() => undefined)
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

/** Resolves the bot's paired owner DM (most recently used when several are paired) and enqueues one durable outbox row. */
export async function postToOwner(
  runtime: PostToOwnerRuntime,
  input: PostToOwnerInput
): Promise<PostToOwnerResult> {
  const places = (
    await Promise.all([
      hostOwnerPlace(runtime.larkHost, runtime.larkHostLifecycle, input.botId),
      hostOwnerPlace(runtime.telegramHost, runtime.telegramHostLifecycle, input.botId),
      runtime.imessageHost ? runtime.imessageHost.ownerPlace(input.botId) : null
    ])
  ).filter((target): target is OwnerPlaceTarget => target !== null)
  if (places.length === 0) {
    return {
      ok: false,
      reason: 'no_owner_connector',
      message:
        'No paired Feishu, Telegram or iMessage owner DM is connected for this bot on this host.'
    }
  }
  const target = places.reduce((best, next) => (next.lastUsedAt > best.lastUsedAt ? next : best))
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
