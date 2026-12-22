import { PULL_REQUEST_BOT_POST_PRESENTATION } from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-bot-post-presentation'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  PULL_REQUEST_EVENT_PRESENTATION,
  pullRequestEventClientMessageId,
  pullRequestEventText
} from '../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { PRWatchEffect, PRWatchReadValues, PRWatchStorage } from './pr-watch-storage'
import type { AgentSessionJournal } from '../../native-chat/agent-session-journal/journal-store'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/journal-writer-changes'

import type { PRWatchServiceDeps } from './pr-watch-types'

const PR_KEY = /^([^/]+)\/([^/]+)\/([^/#]+)#(\d+)$/u

function eventItem(delivery: NonNullable<PRWatchReadValues['oldest-delivery']>) {
  if (delivery.verdict === 'review-post') {
    const identity = {
      provider: 'orca' as const,
      clientMessageId: `pr-review:${delivery.prKey}:${delivery.postId}`
    }
    return {
      identity,
      itemId: agentJournalItemKey(identity),
      body: {
        kind: 'status' as const,
        presentation: PULL_REQUEST_BOT_POST_PRESENTATION,
        text: delivery.text
      }
    }
  }
  const match = PR_KEY.exec(delivery.prKey)
  if (!match) {
    return null
  }
  const [, forgeHost, owner, repo, number] = match
  const pr = { forgeHost: forgeHost!, owner: owner!, repo: repo!, number: Number(number) }
  const identity = {
    provider: 'orca' as const,
    clientMessageId: pullRequestEventClientMessageId({
      ...pr,
      headSha: delivery.headSha,
      occurrence: delivery.occurrence
    })
  }
  return {
    identity,
    itemId: agentJournalItemKey(identity),
    body: {
      kind: 'status' as const,
      presentation: PULL_REQUEST_EVENT_PRESENTATION,
      tone: delivery.verdict,
      text: pullRequestEventText(delivery.verdict, { ...pr, headSha: delivery.headSha }),
      ciResultAt: delivery.completedAt
    }
  }
}

/** Lines go between turns, never into one: a turn running or about to start waits for its end. */
async function canAppendBetweenTurns(journal: DeliveryInput['journal']): Promise<boolean> {
  const [turn, pending] = await Promise.all([
    journal.reads.newestTurn(),
    journal.reads.pendingSubmissions()
  ])
  return turn?.state !== 'running' && pending.length === 0
}

type DeliveryInput = {
  database: PRWatchStorage
  journal: Pick<AgentSessionJournal, 'appendItem'> & {
    reads: Pick<
      AgentSessionJournal['reads'],
      'newestTurn' | 'pendingSubmissions' | 'hasRecordedItem'
    >
  }
  sessionId: string
  /** The chat's current fence: the line is host bookkeeping in whichever generation is current. */
  fence: number
  signal?: AbortSignal
  openLogger?: PRWatchServiceDeps['logger']
}

type PendingDelivery = {
  input: DeliveryInput
  again: boolean
  checksWaiters: Set<() => void>
  done: Promise<void>
}
const drainsByDatabase = new WeakMap<PRWatchStorage, Map<string, PendingDelivery>>()

/**
 * Appends a chat's pending PR notices, each in the transaction that marks it delivered.
 * One drain per chat at a time; a trigger while one runs makes it look again when it ends.
 */
export function deliverPendingPullRequestEvents(input: DeliveryInput): Promise<void> {
  if (input.signal?.aborted) {
    return Promise.resolve()
  }
  const draining = drainsByDatabase.get(input.database) ?? new Map<string, PendingDelivery>()
  drainsByDatabase.set(input.database, draining)
  const running = draining.get(input.sessionId)
  if (running) {
    running.input = input
    running.again = true
    return waitForDelivery(running, input)
  }
  const state: PendingDelivery = {
    input,
    again: false,
    checksWaiters: new Set(),
    done: Promise.resolve()
  }
  const captureChecksWaiters = () => {
    const waiters = [...state.checksWaiters]
    return () => {
      for (const ready of waiters) {
        state.checksWaiters.delete(ready)
        ready()
      }
    }
  }
  state.done = (async () => {
    try {
      do {
        state.again = false
        const current = state.input
        try {
          await drain(current, captureChecksWaiters)
        } catch (error) {
          if (state.input.journal === current.journal) {
            throw error
          }
        }
      } while (state.again)
    } finally {
      draining.delete(input.sessionId)
    }
  })()
  draining.set(input.sessionId, state)
  return waitForDelivery(state, input)
}

function waitForDelivery(
  state: PendingDelivery,
  { openLogger, sessionId }: DeliveryInput
): Promise<void> {
  if (!openLogger) {
    return state.done
  }
  const checks = Promise.withResolvers<void>()
  state.checksWaiters.add(checks.resolve)
  void checks.promise.then(() =>
    state.done.catch((error: unknown) =>
      openLogger.warn('appending bot review notices on open failed', {
        scope: 'open-pr-events',
        sessionId,
        error
      })
    )
  )
  return Promise.race([checks.promise, state.done]).finally(() => {
    state.checksWaiters.delete(checks.resolve)
  })
}

async function drain(input: DeliveryInput, captureChecksWaiters: () => () => void): Promise<void> {
  const { database, journal, sessionId, fence } = input
  if (database.readOnly) {
    return
  }
  for (;;) {
    if (database.isClosed || input.signal?.aborted || !(await canAppendBetweenTurns(journal))) {
      return
    }
    const checksReady = captureChecksWaiters()
    const delivery = await database.read({ kind: 'oldest-delivery', chatId: sessionId })
    if (!delivery || delivery.verdict === 'review-post') {
      checksReady()
    }
    if (!delivery) {
      return
    }
    const item = eventItem(delivery)
    const operation = {
      kind: 'delivered' as const,
      chatId: sessionId,
      eventId: delivery.eventId,
      itemId: item?.itemId ?? '',
      ...(delivery.verdict === 'review-post' ? { reviewPost: true as const } : {})
    }
    if (!item || (await journal.reads.hasRecordedItem(item.itemId))) {
      await database.write(operation)
      continue
    }
    const written = await journal.appendItem(
      item.identity,
      item.body,
      { fence, turnScope: { kind: 'thread' }, onlyBetweenTurns: true },
      {
        stage: async () => ({
          effects: [{ kind: 'pr-watch', operation }],
          settle: () => {}
        })
      }
    )
    if (!written) {
      return
    }
  }
}

/** Which chats owe lines, so a journal commit starts a drain only where it can append something. */
export class PREventDeliveryTrigger {
  private readonly owed = new Map<string, object>()

  constructor(
    private readonly deps: Pick<
      PRWatchServiceDeps,
      'database' | 'chatFence' | 'logger' | 'openJournal'
    >
  ) {}

  async load(): Promise<void> {
    for (const chatId of await this.deps.database.read({ kind: 'owed-chats' })) {
      this.owed.set(chatId, {})
    }
  }

  forget(chatId: string): void {
    this.owed.delete(chatId)
  }

  async recordHead(
    read: Extract<PRWatchEffect, { kind: 'head' }>['read'],
    stopped: () => boolean
  ): Promise<boolean> {
    if (stopped()) {
      return false
    }
    const { final, chatIds } = await this.deps.database.write({ kind: 'head', read })
    if (!stopped()) {
      this.owe(chatIds)
    }
    return final
  }

  /** A new line is owed; an open chat may take it now. */
  owe(chatIds: readonly string[]): void {
    for (const chatId of chatIds) {
      this.owed.set(chatId, {})
      const journal = this.deps.openJournal(chatId)
      if (journal) {
        this.deliver(chatId, journal)
      }
    }
  }

  /** Streaming commits during a turn cost one set lookup and a turn check, nothing more. */
  committed(
    chatId: string,
    journal: AgentSessionJournal,
    commit: JournalWriterCommit | undefined
  ): void {
    if (
      this.owed.has(chatId) &&
      (commit?.inputChanged ||
        commit?.publication?.items.some(
          ({ body }) =>
            body.kind === 'turn' || (body.kind === 'status' && body.turnLifecycle !== undefined)
        ))
    ) {
      this.deliver(chatId, journal)
    }
  }

  private deliver(chatId: string, journal: AgentSessionJournal): void {
    const fence = this.deps.chatFence(chatId)
    if (fence === null) {
      return
    }
    const { database } = this.deps
    const token = this.owed.get(chatId)
    void deliverPendingPullRequestEvents({ database, journal, sessionId: chatId, fence })
      .then(async () => {
        // The database may be closing during shutdown; that throw is caught below too.
        if (
          !database.isClosed &&
          !(await database.read({ kind: 'has-delivery', chatId })) &&
          this.owed.get(chatId) === token
        ) {
          this.owed.delete(chatId)
        }
      })
      .catch((error: unknown) =>
        this.deps.logger.warn('appending a PR notice failed', { scope: 'pr-watch', chatId, error })
      )
  }
}
