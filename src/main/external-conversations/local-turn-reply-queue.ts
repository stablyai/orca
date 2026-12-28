// One durable retry queue for desktop connectors' owned turn-end replies (e.g. worker reports).
import type { JournalConnectorFilledReply } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorTurnOrigin } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorWorkLink } from '../../shared/connector-work-link-contract'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { chatPaneKey, type ChatNews } from './external-conversation-chat'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { ConversationEvent } from './external-conversation-events'
import { HOST_CLOCK } from './external-conversation-host'
import { findLinkForPane, type ExternalConversationLinkStore } from './external-conversation-links'
import { resolveOriginTurnEnd } from './external-conversation-origin-turn-end'
import {
  turnFailure,
  type ChatTurnEnd,
  type SlackMirrorTurn
} from './external-conversation-turn-ends'
import { conversationPane } from './external-conversation-types'
import { enqueueLocalFilledReply } from '../local-connectors/disconnect-replies'
import { localReplyAccount, localTurnReplyEntry } from './local-connector-replies'

const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 30_000

type TimerHandle = { cancel: () => void }

type QueuedLocalReply = {
  key: string
  entry: JournalConnectorFilledReply
}

export type LocalTurnReplyQueueDeps = {
  journal: () => ConnectorReplyJournal | null
  onSaved?: () => void
  setTimer?: (run: () => void, delayMs: number) => TimerHandle
  retryBaseMs?: number
}

export type LocalTurnReplyScope = {
  sessionId: string
  conversation?: { source: string; externalId: string }
}

function matchesScope(
  entry: Pick<JournalConnectorFilledReply, 'sessionId' | 'conversation'>,
  scope: LocalTurnReplyScope
): boolean {
  return (
    entry.sessionId === scope.sessionId ||
    (scope.conversation !== undefined &&
      entry.conversation.source === scope.conversation.source &&
      entry.conversation.externalId === scope.conversation.externalId)
  )
}

export class LocalTurnReplyQueue {
  private readonly pending: QueuedLocalReply[] = []
  private readonly queuedKeys = new Set<string>()
  private readonly persisting = new Set<
    Pick<JournalConnectorFilledReply, 'sessionId' | 'conversation'>
  >()
  private readonly setTimer: (run: () => void, delayMs: number) => TimerHandle
  private readonly retryBaseMs: number
  private flushing: Promise<void> | null = null
  private flushAgain = false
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

  /** Read-only: whether `scope` has a queued local reply or an in-flight watched persistence. */
  hasPendingFor(scope: LocalTurnReplyScope): boolean {
    return (
      this.pending.some(({ entry }) => matchesScope(entry, scope)) ||
      [...this.persisting].some((entry) => matchesScope(entry, scope))
    )
  }

  /** Synchronously queues a desktop owned turn-end reply; returns false when read-only or not applicable. */
  enqueue(event: Extract<ConversationEvent, { kind: 'turn-ended' }>): boolean {
    if (this.disposed || this.deps.journal()?.readOnly) {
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
    this.pending.push({ key, entry })
    if (!this.retryTimer) {
      void this.flush()
    }
    return true
  }

  /** Persists a watched Lark/Telegram turn-end reply before suppressing direct fallback; iMessage stays queued. */
  async persistWatched(
    event: Extract<ConversationEvent, { kind: 'turn-ended' }>
  ): Promise<boolean> {
    if (event.conversation.source === 'imessage') {
      return this.enqueue(event)
    }
    const journal = this.deps.journal()
    if (this.disposed || !journal?.enqueueFilled || journal.readOnly) {
      return false
    }
    const entry = localTurnReplyEntry(event)
    if (!entry) {
      return false
    }
    const flight = { sessionId: entry.sessionId, conversation: entry.conversation }
    this.persisting.add(flight)
    try {
      if (await enqueueLocalFilledReply(journal, entry)) {
        if (!this.disposed) {
          this.deps.onSaved?.()
        }
        return true
      }
    } catch (error) {
      console.warn(
        '[connector] could not save watched local turn reply; using direct fallback',
        error
      )
    } finally {
      this.persisting.delete(flight)
    }
    return false
  }

  /** Flushes queued rows in FIFO order; retries transiently failed writes with bounded backoff. */
  flush(): Promise<void> {
    if (this.disposed || this.pending.length === 0) {
      return Promise.resolve()
    }
    if (this.flushing) {
      this.flushAgain = true
      return this.flushing
    }
    this.clearRetryTimer()
    const run = this.drainPending().finally(() => {
      if (this.flushing === run) {
        this.flushing = null
      }
      if (this.flushAgain && !this.disposed && !this.retryTimer && this.pending.length > 0) {
        this.flushAgain = false
        return this.flush()
      }
      return undefined
    })
    this.flushing = run
    return run
  }

  private async drainPending(): Promise<void> {
    let savedAny = false
    while (!this.disposed && this.pending.length > 0) {
      const head = this.pending[0]!
      const journal = this.deps.journal()
      if (!journal?.enqueueFilled) {
        this.scheduleRetry()
        break
      }
      if (journal.readOnly) {
        if (this.pending[0] === head) {
          this.pending.shift()
        }
        this.queuedKeys.delete(head.key)
        continue
      }
      let saved = false
      try {
        saved = await enqueueLocalFilledReply(journal, head.entry)
      } catch (error) {
        console.warn('[connector] could not save local turn reply; will retry', error)
      }
      if (this.disposed) {
        break
      }
      if (!saved) {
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
    if (savedAny && !this.disposed) {
      this.deps.onSaved?.()
    }
  }

  dispose(): void {
    this.disposed = true
    this.flushAgain = false
    this.clearRetryTimer()
    this.pending.length = 0
    this.queuedKeys.clear()
    this.persisting.clear()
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

export type EnqueueLocalTurnReply = (
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>,
  mode?: 'watched' | 'unwatched'
) => boolean | Promise<boolean>

/** Builds and emits an ended turn, routing desktop owned replies through the shared outbox as stateOnly. */
export async function emitEndedTurn(input: {
  end: ChatTurnEnd
  turn: EndedChatTurn
  endFields: Pick<
    Extract<ConversationEvent, { kind: 'turn-ended' }>,
    'turnId' | 'origin' | 'answerDeliveryId'
  >
  words: string | null
  workLinks: ConnectorWorkLink[]
  mirrored: SlackMirrorTurn | null | undefined
  enqueueLocalTurnReply?: EnqueueLocalTurnReply
}): Promise<void> {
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
  const persisted = Boolean(await enqueueLocalTurnReply?.(event, 'watched'))
  if (!end.current()) {
    if (!persisted) {
      void enqueueLocalTurnReply?.(event, 'unwatched')
    }
    return
  }
  end.emit(persisted ? { ...event, stateOnly: true as const } : event)
}

/** Captures a desktop worker-report or delivery turn end while no connector watcher is attached. */
export function handleUnwatchedLocalTurnEnd(input: {
  store: ExternalConversationLinkStore
  news: Extract<ChatNews, { kind: 'turn-ended' }>
  origin: ConnectorTurnOrigin
  signal: AbortSignal
  enqueueLocalTurnReply: EnqueueLocalTurnReply
  track?: (paneKey: string, work: Promise<unknown>) => void
}): void {
  const { store, news, origin, signal, enqueueLocalTurnReply, track } = input
  if (signal.aborted) {
    return
  }
  const paneKey = chatPaneKey(news.sessionId)
  const linked = findLinkForPane(store, paneKey)
  if (!linked || !localReplyAccount(linked.link)) {
    return
  }
  const work = news.readTurn().then(
    async (turn) => {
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
      await enqueueLocalTurnReply(
        {
          ...ended,
          ...originEnd.endFields,
          lastAssistantMessage: words
        },
        'unwatched'
      )
    },
    (error: unknown) => {
      console.warn('[connector] could not read unwatched local turn end', error)
    }
  )
  if (track) {
    track(paneKey, work)
  } else {
    void work
  }
}
