// Local desktop chat-action adapter contract and registry.
import type { Bot } from '#shared/bot-types'
import type {
  BotConnectorWorkspace,
  LocalChatConnectorState
} from '#shared/bots/connectors/bot-connectors-view'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse,
  ConnectorActionVerb
} from '#shared/connector-action-contract'
import type { ConnectorSource } from '#shared/connectors/external-conversation-link'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import type { LocalConnectorSource } from './admission'
import type { LocalTriggerRef, LocalTriggerRole } from './message-trigger-refs'
import type { PostToOwnerRuntime } from './post-to-owner'

export type LocalChatActionRuntime = Partial<PostToOwnerRuntime> & {
  getExternalConversationSeam?: () => Pick<ExternalConversationSeam, 'replyTarget'> | null
}

/** Whom a turn is for: the owner, one person who may only ask, or somebody Orca cannot name. */
export type LocalTurnPerson =
  | { kind: 'owner' }
  | {
      kind: 'person'
      source: ConnectorSource | 'orca'
      userId: string
      workspaceId: string | null
    }
  | { kind: 'unknown' }

export type LocalActionContext = {
  readonly bot: Bot
  readonly runtime: LocalChatActionRuntime
  readonly wakingTarget: ReplyTarget | null
  /** Read only by those who need it, as it means reading the chat. */
  readonly whom?: () => Promise<LocalTurnPerson>
  readonly signal?: AbortSignal
}

export type LocalChatActions = {
  readonly source: LocalConnectorSource
  /** Workspaces/accounts connected for this bot without calling Orca Cloud. */
  places(bot: Bot, runtime: LocalChatActionRuntime): Promise<BotConnectorWorkspace[]>
  /** Live capability summary intersecting implemented handlers and this bot's live grants. */
  capabilities(bot: Bot, runtime: LocalChatActionRuntime): Promise<LocalChatConnectorState | null>
  /** What a message rule's in=, subject= or from= names, as the value it is matched by. */
  triggerRef?(
    runtime: LocalChatActionRuntime,
    bot: Bot,
    role: LocalTriggerRole,
    written: string
  ): Promise<LocalTriggerRef>
  /** Why the app may keep these places' messages from the bot, or null; no places means anywhere. */
  hearingNote?(
    runtime: LocalChatActionRuntime,
    bot: Bot,
    places: readonly string[]
  ): Promise<string | null>
  /** Execute a scoped action verb on this local connector. */
  act(
    input: { verb: ConnectorActionVerb; ref?: string; args: ConnectorActionArgs },
    context: LocalActionContext
  ): Promise<ConnectorActionResponse>
}

export const USE_REPLY_REFUSAL =
  "This is the conversation that woke you. Nothing sent. Use `orca bot reply --text '...'` or your final answer."

/** Returns a refusal if the caller aborted the RPC before an outbound mutation started. */
export function abortedLocalAction(
  signal: AbortSignal | undefined,
  nothing = 'Nothing sent.'
): Extract<ConnectorActionResponse, { ok: false }> | null {
  return signal?.aborted
    ? { ok: false, refusal: 'request_aborted', message: `Request cancelled. ${nothing}` }
    : null
}

/** Resolves a running local connector host, lazily starting it if configured on this host. */
export async function resolveLocalActionHost<THost>(
  live: unknown,
  lifecycle: { startIfConfigured(): Promise<unknown> } | null | undefined,
  isHost: (value: unknown) => value is THost
): Promise<THost | null> {
  const candidate = live ?? (await lifecycle?.startIfConfigured().catch(() => null))
  return isHost(candidate) ? candidate : null
}

/** Wraps a local chat-action adapter so its implementation module loads only once configured or invoked. */
export function createLazyLocalChatActions(
  source: LocalConnectorSource,
  isConfigured: (bot: Bot) => boolean,
  load: () => Promise<LocalChatActions>
): LocalChatActions {
  return {
    source,
    places: async (bot, runtime) => (isConfigured(bot) ? (await load()).places(bot, runtime) : []),
    capabilities: async (bot, runtime) =>
      isConfigured(bot) ? (await load()).capabilities(bot, runtime) : null,
    act: async (input, context) => (await load()).act(input, context),
    hearingNote: async (...asked) => (await load()).hearingNote?.(...asked) ?? null,
    triggerRef: async (runtime, bot, role, written) => {
      const find = (await load()).triggerRef
      if (!find) {
        throw new Error(`${source} messages can't start automations.`)
      }
      return find(runtime, bot, role, written)
    }
  }
}

const localAdapters = new Map<LocalConnectorSource, LocalChatActions>()

export function registerLocalChatActions(adapter: LocalChatActions): () => void {
  localAdapters.set(adapter.source, adapter)
  return () => {
    if (localAdapters.get(adapter.source) === adapter) {
      localAdapters.delete(adapter.source)
    }
  }
}

export function getLocalChatActions(source: LocalConnectorSource): LocalChatActions | null {
  return localAdapters.get(source) ?? null
}

export function listLocalChatActions(): LocalChatActions[] {
  return [...localAdapters.values()]
}
