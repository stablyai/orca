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
import type { BotResultPlace } from '#shared/bots/connectors/bot-result-places'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import type { LocalConnectorSource } from './admission'
import type { LocalTriggerRef, LocalTriggerRole } from './message-trigger-refs'
import type { OwnerPlaceRuntime } from './post-to-owner'

export type LocalChatActionRuntime = OwnerPlaceRuntime & {
  parts: {
    bots: {
      getExternalConversationSeam?: () => Pick<ExternalConversationSeam, 'replyTarget'> | null
    }
  }
}

export type LocalActionContext = {
  readonly bot: Bot
  /** The chat that acts. */
  readonly sessionId?: string
  readonly runtime: LocalChatActionRuntime
  readonly wakingTarget: ReplyTarget | null
  /** Whom a read by this run is for. */
  readonly readIsFor: () => Promise<BotRequestAsker>
  /** Whether Orca verified that the chat itself acts; else a post counts as nobody's. */
  readonly verified?: boolean
  readonly signal?: AbortSignal
}

/** The app looked through all its places and has none by those words. */
export class NoSuchLocalPlaceError extends Error {}

/** A group a bot's results may go to, as its app names it. */
export type LocalResultPlace = {
  ref: string
  label: string
  /** Whether that person is in it; rejects when the app can't say. */
  hasPerson(person: { workspaceId: string | null; userId: string }): Promise<boolean>
}

export type LocalResultPlaces = {
  places: Omit<BotResultPlace, 'app'>[]
  state: 'complete' | 'more' | 'failed'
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
  /** The group a name or ref means, once the bot may post there; throws, in words, when it may not. */
  resultPlace(runtime: LocalChatActionRuntime, bot: Bot, written: string): Promise<LocalResultPlace>
  /** Every group results may go to now. */
  resultPlaces(runtime: LocalChatActionRuntime, bot: Bot): Promise<LocalResultPlaces>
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
    },
    resultPlace: async (...asked) => (await load()).resultPlace(...asked),
    resultPlaces: async (...asked) => (await load()).resultPlaces(...asked)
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
