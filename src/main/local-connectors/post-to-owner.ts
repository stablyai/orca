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
import { LOCAL_CONNECTOR_CAPABILITIES, type LocalConnectorSource } from './capabilities'
import type { ChatAdapter, OwnerPlaceTarget } from './chat-adapter'

export type PostToOwnerFailureReason =
  | 'no_owner_connector'
  | 'ambiguous_owner_connector'
  | 'reply_not_saved'

export type PostToOwnerResult =
  | { ok: true; target: OwnerPlaceTarget }
  | {
      ok: false
      reason: PostToOwnerFailureReason
      message: string
      connectors?: readonly LocalConnectorSource[]
    }

export type PostToOwnerInput = {
  botId: string
  postId: string
  text: string
  connector?: LocalConnectorSource
  sessionId?: string
}

export type PostToOwnerDeps = {
  adapters: readonly Pick<ChatAdapter, 'source' | 'can' | 'ownerPlace'>[]
  journal: () => Promise<ConnectorReplyJournal | null> | ConnectorReplyJournal | null
  onSaved?: () => void
  now?: () => number
}

const CONNECTOR_CLI_NAME: Readonly<Record<LocalConnectorSource, string>> = {
  lark: 'feishu',
  telegram: 'telegram',
  imessage: 'imessage'
}

const CONNECTOR_DISPLAY_NAME: Readonly<Record<LocalConnectorSource, string>> = {
  lark: 'Feishu / Lark',
  telegram: 'Telegram',
  imessage: 'iMessage'
}

/** Resolves the bot's paired owner DM via desktop adapter `ownerPlace()` and enqueues one durable outbox row. */
export async function postToOwner(
  deps: PostToOwnerDeps,
  input: PostToOwnerInput
): Promise<PostToOwnerResult> {
  const candidates = deps.adapters.filter(
    (a) => a.can.postFirst && a.ownerPlace && (!input.connector || a.source === input.connector)
  )
  const resolved = (
    await Promise.all(candidates.map((a) => Promise.resolve(a.ownerPlace!(input.botId))))
  ).filter((target): target is OwnerPlaceTarget => target !== null)
  if (resolved.length === 0) {
    const label = input.connector
      ? CONNECTOR_DISPLAY_NAME[input.connector]
      : 'Feishu / Lark, Telegram or iMessage'
    return {
      ok: false,
      reason: 'no_owner_connector',
      message: `No paired ${label} owner DM is connected for this bot on this host.`
    }
  }
  if (resolved.length > 1) {
    const choices = resolved.map((m) => `owner:${CONNECTOR_CLI_NAME[m.source]}`).join(', ')
    return {
      ok: false,
      reason: 'ambiguous_owner_connector',
      connectors: resolved.map((target) => target.source),
      message: `More than one paired owner DM is connected for this bot; pick one with ${choices}.`
    }
  }
  const target = resolved[0]!
  let saved = false
  try {
    saved = await enqueueLocalPostRow(await deps.journal(), {
      account: target.account,
      postId: input.postId,
      conversation: { source: target.source, externalId: target.externalId },
      sessionId: input.sessionId ?? `post:${input.botId}`,
      text: input.text,
      filledAt: deps.now?.()
    })
  } catch (error) {
    console.warn('[connector] could not save proactive owner post', error)
  }
  if (!saved) {
    return {
      ok: false,
      reason: 'reply_not_saved',
      message: 'Nothing was posted: the reply could not be saved.'
    }
  }
  deps.onSaved?.()
  return { ok: true, target }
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

function runtimeOwnerAdapter(
  source: LocalConnectorSource,
  getHost: () => Promise<OwnerPlaceHost | null> | OwnerPlaceHost | null
): Pick<ChatAdapter, 'source' | 'can' | 'ownerPlace'> {
  return {
    source,
    can: LOCAL_CONNECTOR_CAPABILITIES[source],
    ownerPlace: async (botId) => (await getHost())?.ownerPlace(botId) ?? null
  }
}

/** Builds the three desktop adapters bound to a live runtime for `postToOwner`. */
export function runtimeOwnerPlaceAdapters(
  runtime: PostToOwnerRuntime
): readonly Pick<ChatAdapter, 'source' | 'can' | 'ownerPlace'>[] {
  return [
    runtimeOwnerAdapter(
      'lark',
      async () =>
        runtime.larkHost ??
        (await runtime.larkHostLifecycle?.startIfConfigured().catch(() => null)) ??
        null
    ),
    runtimeOwnerAdapter(
      'telegram',
      async () =>
        runtime.telegramHost ??
        (await runtime.telegramHostLifecycle?.startIfConfigured().catch(() => null)) ??
        null
    ),
    runtimeOwnerAdapter('imessage', () => runtime.imessageHost ?? null)
  ]
}

export function postToOwnerOnRuntime(
  runtime: PostToOwnerRuntime,
  input: PostToOwnerInput
): Promise<PostToOwnerResult> {
  return postToOwner(
    {
      adapters: runtimeOwnerPlaceAdapters(runtime),
      journal: () => resolveRuntimeJournal(runtime),
      onSaved: () => wakeReplyDrainers(runtime)
    },
    input
  )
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
  const saved = await enqueueLocalPostRow(await resolveRuntimeJournal(runtime), {
    account,
    postId: input.postId,
    conversation: input.conversation,
    sessionId: input.sessionId ?? `post:${input.conversation.externalId}`,
    text: input.text
  })
  if (saved) {
    wakeReplyDrainers(runtime)
  }
  return saved
}
