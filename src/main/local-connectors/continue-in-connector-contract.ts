// Unidirectional adapter contract and registry for continuing a native Bot chat in a paired local IM DM topic.
// Never imports platform connector modules (`lark/`, `telegram/`, `imessage/`).
import type { NativeChatAgent } from '../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { Bot } from '../../shared/bot-types'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ExternalConversationLinkStore } from '../external-conversations/external-conversation-links'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type {
  NativeChatSummary,
  NativeChatSummaryJournalReader
} from './continue-in-connector-summary'

export type ContinueInConnectorChannel = 'lark'

export type ContinueInConnectorAvailability = {
  available: boolean
  lastActivityAt: number
  reason?: string
}

export type ContinueInConnectorAnchor = {
  source: ContinueInConnectorChannel
  externalId: string
  chatId: string
  rootMessageId: string
  threadId?: string
  appId?: string
  account: string
  openerName?: string
  place?: string
  title?: string
}

export type CapturedTurnCompletion = {
  sessionId: string
  turnId: string
  completedAt: number
}

export type ContinueInConnectorRuntime = {
  store: ExternalConversationLinkStore
  getSeam: () => Pick<ExternalConversationSeam, 'attachExistingLink' | 'signal'> | null
  larkHost?: unknown
  larkHostLifecycle?: { startIfConfigured(): Promise<unknown> } | null
  getOrchestrationDb?: () => Pick<OrchestrationDb, 'db'> | null
  readJournal?: (sessionId: string) => Promise<NativeChatSummaryJournalReader | null>
  /** Captures turn completions that finish while `openAnchorThread` is awaiting network I/O. */
  watchTurnCompletion?: (
    sessionIds: readonly string[],
    onCompleted: (completion: CapturedTurnCompletion) => void
  ) => () => void
  /** Enqueues a captured mid-handoff turn reply into the connector reply outbox (returns false when transient unavailability requires retry). */
  enqueueCapturedTurnReply?: (
    link: ExternalConversationLink,
    completion: CapturedTurnCompletion,
    isStillLinked?: () => boolean
  ) => Promise<boolean | void>
  notifyConversationLinked?: () => void
  now?: () => number
}

export type ContinueInConnectorAdapter = {
  readonly channel: ContinueInConnectorChannel
  readonly label: string
  checkAvailable(
    bot: Bot,
    runtime: ContinueInConnectorRuntime,
    appId?: string
  ): Promise<ContinueInConnectorAvailability>
  openAnchorThread(input: {
    bot: Bot
    sessionId: string
    summary: NativeChatSummary
    runtime: ContinueInConnectorRuntime
    appId?: string
    signal?: AbortSignal
    /** Resolves once the workspace link commits (or rolls back), letting adapters hold early inbound replies. */
    untilCommitted?: Promise<void>
  }): Promise<ContinueInConnectorAnchor>
  afterLinked?(input: {
    bot: Bot
    anchor: ContinueInConnectorAnchor
    link: ExternalConversationLink
    runtime: ContinueInConnectorRuntime
  }): void | Promise<void>
}

export type ContinueInConnectorInput = {
  bot: Bot
  sessionId: string
  lineageSessionIds?: readonly string[]
  agent: NativeChatAgent
  record?: Pick<AgentSessionConversationView, 'conversationName' | 'lastTurn'> | null
  channel?: ContinueInConnectorChannel
  appId?: string
  signal?: AbortSignal
}

export type ContinueInConnectorResult =
  | {
      status: 'continued'
      channel: ContinueInConnectorChannel
      appId?: string
      botId: string
      botName: string
      sessionId: string
      externalId: string
      chatId: string
      rootMessageId: string
      threadId?: string
      title: string
      alreadyLinked: false
    }
  | {
      status: 'already_linked'
      channel: ExternalConversationLink['source']
      botId: string
      botName: string
      sessionId: string
      externalId: string
      place?: string
      alreadyLinked: true
    }

export type ContinueInConnectorErrorCode =
  | 'bot_paused'
  | 'connectors_disabled'
  | 'channel_unavailable'
  | 'no_connector_available'
  | 'ambiguous_channel'
  | 'continue_in_progress'
  | 'anchor_send_failed'
  | 'topic_reply_failed'

export class ContinueInConnectorError extends Error {
  constructor(
    readonly code: ContinueInConnectorErrorCode,
    message: string,
    readonly details?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'ContinueInConnectorError'
  }
}

const adapters = new Map<ContinueInConnectorChannel, ContinueInConnectorAdapter>()

export function registerContinueInConnectorAdapter(
  adapter: ContinueInConnectorAdapter
): () => void {
  adapters.set(adapter.channel, adapter)
  return () => {
    if (adapters.get(adapter.channel) === adapter) {
      adapters.delete(adapter.channel)
    }
  }
}

export function getContinueInConnectorAdapter(
  channel: ContinueInConnectorChannel
): ContinueInConnectorAdapter | null {
  return adapters.get(channel) ?? null
}

export function listContinueInConnectorAdapters(): ContinueInConnectorAdapter[] {
  return [...adapters.values()]
}
