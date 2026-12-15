// One durable retry queue for desktop connectors' owned turn-end replies (e.g. worker reports).
import type { JournalConnectorFilledReply } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorTurnOrigin } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import {
  chatPaneKey,
  chatTurnFacts,
  sessionProviderOf,
  watchChatNews,
  type ChatNews
} from './external-conversation-chat'
import type { ChatDeliveries } from './external-conversation-chat-delivery'
import { chatPromptFacts } from './external-conversation-chat-prompts'
import { ConversationEvents, type ConversationEvent } from './external-conversation-events'
import {
  HOST_CLOCK,
  type ExternalConversationHost,
  type ExternalConversationSeamDeps
} from './external-conversation-host'
import { findLinkForPane, type ExternalConversationLinkStore } from './external-conversation-links'
import { resolveOriginTurnEnd } from './external-conversation-origin-turn-end'
import { chatPromptReads } from './external-conversation-prompt-standing'
import { conversationPane } from './external-conversation-types'
import { conversationWorkerActivities } from './external-conversation-workers'
import type { ConnectorWorkLink } from '../../shared/connector-work-link-contract'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import {
  turnFailure,
  type ChatTurnEnd,
  type SlackMirrorTurn
} from './external-conversation-turn-ends'
import { localReplyAccount, localTurnReplyEntry } from './local-connector-replies'

const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 30_000

type TimerHandle = { cancel: () => void }

type QueuedLocalReply = {
  key: string
  entry: JournalConnectorFilledReply
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
}

export type LocalTurnReplyQueueDeps = {
  journal: () => ConnectorReplyJournal | null
  onSaved?: () => void
  /** Called when the journal is read-only (enqueueFilled returns false); true drops the row as directly handled. */
  onReadOnly?: (event: Extract<ConversationEvent, { kind: 'turn-ended' }>) => boolean
  setTimer?: (run: () => void, delayMs: number) => TimerHandle
  retryBaseMs?: number
}

export class LocalTurnReplyQueue {
  private readonly pending: QueuedLocalReply[] = []
  private readonly queuedKeys = new Set<string>()
  private readonly setTimer: (run: () => void, delayMs: number) => TimerHandle
  private readonly retryBaseMs: number
  private flushing: Promise<void> | null = null
  private retryTimer: TimerHandle | null = null
  private retryAttempt = 0
  private disposed = false

  constructor(private readonly deps: LocalTurnReplyQueueDeps) {
    this.setTimer = deps.setTimer ?? HOST_CLOCK.setTimer
    this.retryBaseMs = deps.retryBaseMs ?? RETRY_BASE_MS
  }

  get pendingCount(): number {
    return this.pending.length
  }

  /** Synchronously queues a desktop owned turn-end reply before any await so callers cannot race or double-send. */
  enqueue(event: Extract<ConversationEvent, { kind: 'turn-ended' }>): boolean {
    if (this.disposed) {
      return false
    }
    const entry = localTurnReplyEntry(event)
    if (!entry) {
      return false
    }
    const key = `${entry.account}\0${entry.deliveryId}`
    if (this.queuedKeys.has(key)) {
      return true
    }
    this.queuedKeys.add(key)
    this.pending.push({ key, entry, event })
    void this.flush()
    return true
  }

  /** Flushes queued rows in FIFO order; retries transiently failed or read-only journal writes with backoff. */
  flush(): Promise<void> {
    if (this.disposed || this.pending.length === 0) {
      return Promise.resolve()
    }
    if (this.flushing) {
      return this.flushing
    }
    this.clearRetryTimer()
    const run = (async () => {
      let savedAny = false
      try {
        while (!this.disposed && this.pending.length > 0) {
          const head = this.pending[0]!
          const journal = this.deps.journal()
          if (!journal?.enqueueFilled) {
            this.scheduleRetry()
            break
          }
          let saved: boolean | 'error' = 'error'
          try {
            saved = await journal.enqueueFilled(head.entry)
          } catch (error) {
            console.warn('[connector] could not save local turn reply; will retry', error)
          }
          if (this.disposed) {
            break
          }
          if (saved === false && this.deps.onReadOnly?.(head.event)) {
            if (this.pending[0] === head) {
              this.pending.shift()
            }
            this.queuedKeys.delete(head.key)
            this.retryAttempt = 0
            continue
          }
          if (saved !== true) {
            this.scheduleRetry()
            break
          }
          if (this.pending[0] === head) {
            this.pending.shift()
          }
          this.queuedKeys.delete(head.key)
          this.retryAttempt = 0
          savedAny = true
        }
      } finally {
        // Cleared synchronously in the same tick as the loop exit so no newly queued item is stranded.
        this.flushing = null
      }
      if (savedAny && !this.disposed) {
        this.deps.onSaved?.()
      }
    })()
    this.flushing = run
    return run
  }

  dispose(): void {
    this.disposed = true
    this.clearRetryTimer()
    this.pending.length = 0
    this.queuedKeys.clear()
  }

  private clearRetryTimer(): void {
    this.retryTimer?.cancel()
    this.retryTimer = null
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer) {
      return
    }
    const delayMs = Math.min(RETRY_MAX_MS, this.retryBaseMs * 2 ** this.retryAttempt)
    this.retryAttempt += 1
    this.retryTimer = this.setTimer(() => {
      this.retryTimer = null
      void this.flush()
    }, delayMs)
  }
}

/** Builds and emits an ended turn, routing desktop owned replies through the shared outbox as stateOnly. */
export function emitEndedTurn(input: {
  end: ChatTurnEnd
  turn: EndedChatTurn
  endFields: Pick<
    Extract<ConversationEvent, { kind: 'turn-ended' }>,
    'turnId' | 'origin' | 'answerDeliveryId'
  >
  words: string | null
  workLinks: ConnectorWorkLink[]
  mirrored: SlackMirrorTurn | null | undefined
  enqueueLocalTurnReply?: (event: Extract<ConversationEvent, { kind: 'turn-ended' }>) => boolean
}): void {
  const { end, turn, endFields, words, workLinks, mirrored, enqueueLocalTurnReply } = input
  const event: Extract<ConversationEvent, { kind: 'turn-ended' }> = {
    ...end.ended,
    ...end.turnFor(turn),
    ...endFields,
    ...(words ? { lastAssistantMessage: words } : {}),
    ...turnFailure(end, turn),
    ...(workLinks.length > 0 ? { links: workLinks } : {})
  }
  if (mirrored) {
    mirrored.release(event)
    return
  }
  end.emit(enqueueLocalTurnReply?.(event) ? { ...event, stateOnly: true as const } : event)
}

/** Builds ConversationEvents for ExternalConversationSeam with unwatched fallback wired. */
export function createSeamEvents(
  deps: ExternalConversationSeamDeps,
  chatDeliveries: ChatDeliveries,
  signal: AbortSignal,
  host: ExternalConversationHost,
  promptsAudience: () => boolean
): ConversationEvents {
  const facts = chatTurnFacts(host.chat, deps.store, (id) => chatDeliveries.pending(id))
  return new ConversationEvents({
    store: deps.store,
    readHookRow: deps.readHookRow,
    onAgentPaneChange: deps.onAgentPaneChange,
    agentOf: (id) => sessionProviderOf(host.chat, id),
    ...chatPromptReads(host.chat),
    onChatNews: (fn) => (host.chat ? watchChatNews(host.chat, fn) : () => {}),
    onWatchDisposed: () =>
      chatDeliveries.followUnwatched(
        host.chat ?? deps.unwatchedChatHost,
        unwatchedLocalTurnEndHandler({ ...deps, signal })
      ),
    chatTurnOrigin: (id, at) => chatDeliveries.origin(id, at),
    ...(deps.actsForOf ? { actsForOf: deps.actsForOf } : {}),
    chatTurnDelivered: facts.delivered,
    runningTurnReported: facts.reported,
    chatTurnDelivery: (id, at) => chatDeliveries.started(id, at),
    chatTurnWaiting: (id) => chatDeliveries.waiting(id),
    workLinks: async (link) => (await host.bots?.workLinks(link)) ?? [],
    workerActivities: (links, opts) => conversationWorkerActivities(host, links, opts),
    promptsAudience,
    mirrorTurn: (id) => deps.slackMirror?.()?.turnEnded(id) ?? null,
    replyFill: () => deps.replyFill?.() ?? null,
    enqueueLocalTurnReply: deps.enqueueLocalTurnReply,
    ...chatPromptFacts(host.chat),
    ...HOST_CLOCK
  })
}

/** Builds the unwatched-turn callback for ExternalConversationSeam, or undefined if no queue is wired. */
export function unwatchedLocalTurnEndHandler(input: {
  store: ExternalConversationLinkStore
  signal: AbortSignal
  enqueueLocalTurnReply?: (event: Extract<ConversationEvent, { kind: 'turn-ended' }>) => boolean
}):
  | ((news: Extract<ChatNews, { kind: 'turn-ended' }>, origin: ConnectorTurnOrigin) => void)
  | undefined {
  const { store, signal, enqueueLocalTurnReply } = input
  return enqueueLocalTurnReply
    ? (news, origin) =>
        handleUnwatchedLocalTurnEnd({ store, news, origin, signal, enqueueLocalTurnReply })
    : undefined
}

/** Captures a desktop worker-report or delivery turn end while no connector watcher is attached. */
export function handleUnwatchedLocalTurnEnd(input: {
  store: ExternalConversationLinkStore
  news: Extract<ChatNews, { kind: 'turn-ended' }>
  origin: ConnectorTurnOrigin
  signal: AbortSignal
  enqueueLocalTurnReply: (event: Extract<ConversationEvent, { kind: 'turn-ended' }>) => boolean
}): void {
  const { store, news, origin, signal, enqueueLocalTurnReply } = input
  if (signal.aborted) {
    return
  }
  const paneKey = chatPaneKey(news.sessionId)
  const linked = findLinkForPane(store, paneKey)
  if (!linked || !localReplyAccount(linked.link)) {
    return
  }
  void news.readTurn().then(
    (turn) => {
      if (signal.aborted) {
        return
      }
      // Outbox-stamped turns are settled by ConnectorReplyRecovery; never duplicate them as report rows.
      if (
        turn.stamps?.some(
          (stamp) =>
            stamp.conversation.source === linked.link.source &&
            stamp.conversation.externalId === linked.link.externalId
        )
      ) {
        return
      }
      const ended = {
        kind: 'turn-ended' as const,
        ...conversationPane(linked.link, linked.workspace.worktreeId),
        turnId: turn.turnStartedAt ?? null,
        stopReason: news.outcome,
        at: news.at
      }
      const originEnd = resolveOriginTurnEnd({ turn, linked, origin, paneKey, ended })
      if (!originEnd.reported && origin !== 'delivery') {
        return
      }
      const words = originEnd.words('not-covered')
      if (!words) {
        return
      }
      // Check live link synchronously right before enqueuing (no await between check and write).
      if (signal.aborted || !originEnd.matches(findLinkForPane(store, paneKey) ?? undefined)) {
        return
      }
      enqueueLocalTurnReply({
        ...ended,
        ...originEnd.endFields,
        lastAssistantMessage: words
      })
    },
    (error: unknown) => {
      console.warn('[connector] could not read unwatched local turn end', error)
    }
  )
}
