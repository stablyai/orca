import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorFilledReply } from '#shared/agent-session/journal/journal-connector-reply'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { chatPaneKey } from './external-conversation-chat'
import type { ConversationEvent } from './external-conversation-events'
import { emitEndedTurn, LocalTurnReplyQueue } from './local-turn-reply-queue'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../runtime/orchestration/db/orchestration-db'

const SESSION_ID = 'sess-local-report-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const WORKTREE_ID = 'wt-local-report'

const IMESSAGE_LINK: ExternalConversationLink = {
  source: 'imessage',
  externalId: 'imessage:gen-durable-1',
  paneKey: PANE_KEY,
  sessionId: SESSION_ID,
  agent: 'claude',
  bot: { kind: 'bot', botId: 'bot-scout' },
  createdAt: 1_700_000_000_000
}

function reportEvent(
  text: string,
  at: number,
  externalId = IMESSAGE_LINK.externalId
): Extract<ConversationEvent, { kind: 'turn-ended' }> {
  return {
    kind: 'turn-ended',
    conversation: { source: 'imessage', externalId },
    worktreeId: WORKTREE_ID,
    paneKey: PANE_KEY,
    turnId: 100,
    stopReason: 'success',
    origin: 'delivery',
    lastAssistantMessage: text,
    at
  }
}

describe('LocalTurnReplyQueue', () => {
  it('deduplicates concurrent enqueues synchronously, preserves FIFO order, and retries throws and transient false', async () => {
    vi.useFakeTimers()
    try {
      const firstGate = Promise.withResolvers<boolean>()
      const saved: JournalConnectorFilledReply[] = []
      let attempts = 0
      const journal: ConnectorReplyJournal = {
        read: async () => [],
        readOwed: async () => [],
        fillOutcomes: async () => true,
        sent: async () => undefined,
        enqueueFilled: async (entry) => {
          attempts += 1
          if (attempts === 1) {
            // First write hangs while a duplicate and a second distinct report arrive concurrently.
            const ok = await firstGate.promise
            if (ok) {
              saved.push(entry)
            }
            return ok
          }
          if (attempts === 2) {
            throw new Error('transient_sqlite_busy')
          }
          if (attempts === 3) {
            return false // Transient false return retries with backoff.
          }
          saved.push(entry)
          return true
        }
      }
      const onSaved = vi.fn()
      const queue = new LocalTurnReplyQueue({
        journal: () => journal,
        onSaved,
        retryBaseMs: 50
      })

      const ev1 = reportEvent('First worker report', 1_000)
      const ev2 = reportEvent('Second worker report', 2_000)
      // Synchronously enqueue ev1 twice and ev2 while ev1's first write is still in flight.
      expect(queue.enqueue(ev1)).toBe(true)
      expect(queue.enqueue(ev1)).toBe(true)
      expect(queue.enqueue(ev2)).toBe(true)
      expect(queue.pendingCount).toBe(2)

      // Let first write return false: retry timer stays armed despite concurrent ev2 enqueue.
      firstGate.resolve(false)
      await vi.advanceTimersByTimeAsync(0)
      expect(attempts).toBe(1)
      expect(saved).toEqual([])
      expect(onSaved).not.toHaveBeenCalled()

      // Ordinary enqueue during retry backoff does not bypass the delay.
      const ev3 = reportEvent('Third worker report', 3_000)
      expect(queue.enqueue(ev3)).toBe(true)
      await vi.advanceTimersByTimeAsync(49)
      expect(attempts).toBe(1)

      await vi.advanceTimersByTimeAsync(1) // retry #2 at 50ms -> throws
      expect(attempts).toBe(2)
      expect(saved).toEqual([])

      await vi.advanceTimersByTimeAsync(100) // retry #3 -> returns false
      expect(attempts).toBe(3)
      expect(saved).toEqual([])

      await vi.advanceTimersByTimeAsync(200) // retry #4, #5 & #6 -> all succeed in FIFO order
      expect(saved.map((entry) => entry.prose)).toEqual([
        'First worker report',
        'Second worker report',
        'Third worker report'
      ])
      expect(queue.pendingCount).toBe(0)
      expect(onSaved).toHaveBeenCalledTimes(1)
      queue.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('saves a report queued with no open journal once the journal opens, followed by a second report', async () => {
    vi.useFakeTimers()
    try {
      const saved: JournalConnectorFilledReply[] = []
      let journal: ConnectorReplyJournal | null = null
      const queue = new LocalTurnReplyQueue({ journal: () => journal, retryBaseMs: 50 })

      expect(queue.enqueue(reportEvent('report', 1_000))).toBe(true)
      expect(queue.pendingCount).toBe(1)

      journal = {
        readOnly: false,
        read: async () => [],
        readOwed: async () => [],
        fillOutcomes: async () => true,
        sent: async () => undefined,
        enqueueFilled: async (entry) => {
          saved.push(entry)
          return true
        }
      }
      await queue.flush()
      expect(queue.enqueue(reportEvent('second', 2_000))).toBe(true)
      await queue.flush()

      expect(saved.map((entry) => entry.prose)).toEqual(['report', 'second'])
      expect(queue.pendingCount).toBe(0)
      queue.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['lark', 'cli_app1:dm:oc_chat1'],
    ['telegram', 'telegram:tg_bot1:1001:dm']
  ] as const)(
    'keeps direct fallback on read-only or failed watched journal writes and suppresses only on confirmed commit for %s',
    async (source, externalId) => {
      const makeEnd = (emitted: ConversationEvent[]) => ({
        agent: 'claude' as const,
        news: {
          kind: 'turn-ended' as const,
          sessionId: SESSION_ID,
          outcome: 'success' as const,
          at: 5_000,
          readTurn: async () => ({
            turnStartedAt: 4_000,
            lastAssistantMessage: 'Worker finished'
          })
        },
        ended: {
          kind: 'turn-ended' as const,
          conversation: { source, externalId },
          worktreeId: WORKTREE_ID,
          paneKey: PANE_KEY,
          turnId: 4_000,
          stopReason: 'success' as const,
          at: 5_000
        },
        turnFor: () => ({}),
        emit: (event: ConversationEvent) => emitted.push(event),
        workersChecked: async () => undefined,
        current: () => true,
        leave: { settle: () => {} }
      })
      const turn = { turnStartedAt: 4_000, lastAssistantMessage: 'Worker finished' }
      const endFields = { turnId: 4_000, origin: 'delivery' as const }

      // 1) Read-only journal: does not write or suppress direct delivery.
      const readOnlyWrite = vi.fn(async () => true)
      const readOnlyQueue = new LocalTurnReplyQueue({
        journal: () => ({
          readOnly: true,
          read: async () => [],
          readOwed: async () => [],
          fillOutcomes: async () => false,
          sent: async () => undefined,
          enqueueFilled: readOnlyWrite
        }),
        retryBaseMs: 50
      })
      const roEmitted: ConversationEvent[] = []
      await emitEndedTurn({
        end: makeEnd(roEmitted),
        turn,
        endFields,
        words: 'Worker finished',
        workLinks: [],
        mirrored: null,
        enqueueLocalTurnReply: (ev, mode) =>
          mode === 'watched' ? readOnlyQueue.persistWatched(ev) : readOnlyQueue.enqueue(ev)
      })
      expect(readOnlyWrite).not.toHaveBeenCalled()
      expect(readOnlyQueue.pendingCount).toBe(0)
      expect(
        roEmitted[0]?.kind === 'turn-ended' ? roEmitted[0].stateOnly : undefined
      ).toBeUndefined()
      readOnlyQueue.dispose()

      // 2) Throwing writable journal: retains direct fallback and leaves no retry row to double-send.
      const failingQueue = new LocalTurnReplyQueue({
        journal: () => ({
          readOnly: false,
          read: async () => [],
          readOwed: async () => [],
          fillOutcomes: async () => false,
          sent: async () => undefined,
          enqueueFilled: async () => {
            throw new Error('disk_full')
          }
        }),
        retryBaseMs: 50
      })
      const failEmitted: ConversationEvent[] = []
      await emitEndedTurn({
        end: makeEnd(failEmitted),
        turn,
        endFields,
        words: 'Worker finished',
        workLinks: [],
        mirrored: null,
        enqueueLocalTurnReply: (ev, mode) =>
          mode === 'watched' ? failingQueue.persistWatched(ev) : failingQueue.enqueue(ev)
      })
      expect(failingQueue.pendingCount).toBe(0)
      expect(
        failEmitted[0]?.kind === 'turn-ended' ? failEmitted[0].stateOnly : undefined
      ).toBeUndefined()
      failingQueue.dispose()

      // 3) Confirmed writable journal commit: emits stateOnly: true and wakes drainers.
      const onSaved = vi.fn()
      const saved: JournalConnectorFilledReply[] = []
      const okQueue = new LocalTurnReplyQueue({
        journal: () => ({
          readOnly: false,
          read: async () => [],
          readOwed: async () => [],
          fillOutcomes: async () => true,
          sent: async () => undefined,
          enqueueFilled: async (entry) => {
            saved.push(entry)
            return true
          }
        }),
        onSaved,
        retryBaseMs: 50
      })
      const okEmitted: ConversationEvent[] = []
      await emitEndedTurn({
        end: makeEnd(okEmitted),
        turn,
        endFields,
        words: 'Worker finished',
        workLinks: [],
        mirrored: null,
        enqueueLocalTurnReply: (ev, mode) =>
          mode === 'watched' ? okQueue.persistWatched(ev) : okQueue.enqueue(ev)
      })
      expect(saved).toHaveLength(1)
      expect(onSaved).toHaveBeenCalledTimes(1)
      expect(okEmitted[0]?.kind === 'turn-ended' ? okEmitted[0].stateOnly : undefined).toBe(true)
      okQueue.dispose()
    }
  )

  it('scopes pending reply and in-flight watched persistence checks to the matching session without blocking unrelated panes', async () => {
    const otherSession = 'sess-local-report-2'
    const otherConversation = { source: 'imessage', externalId: 'imessage:gen-durable-2' }
    const writeGate = Promise.withResolvers<boolean>()
    const queue = new LocalTurnReplyQueue({
      journal: () => ({
        readOnly: false,
        read: async () => [],
        readOwed: async () => [],
        fillOutcomes: async () => true,
        sent: async () => undefined,
        enqueueFilled: async () => writeGate.promise
      }),
      retryBaseMs: 50
    })

    // 1) Queued iMessage reply matches by session OR full conversation key (not source mismatch).
    expect(queue.enqueue(reportEvent('Pending iMessage report', 1_000))).toBe(true)
    expect(
      queue.hasPendingFor({
        sessionId: SESSION_ID,
        conversation: otherConversation
      })
    ).toBe(true)
    expect(
      queue.hasPendingFor({
        sessionId: otherSession,
        conversation: { source: 'imessage', externalId: IMESSAGE_LINK.externalId }
      })
    ).toBe(true)
    expect(
      queue.hasPendingFor({
        sessionId: otherSession,
        conversation: { source: 'slack', externalId: IMESSAGE_LINK.externalId }
      })
    ).toBe(false)
    expect(queue.hasPendingFor({ sessionId: otherSession, conversation: otherConversation })).toBe(
      false
    )

    writeGate.resolve(true)
    await queue.flush()
    expect(
      queue.hasPendingFor({
        sessionId: SESSION_ID,
        conversation: { source: 'imessage', externalId: IMESSAGE_LINK.externalId }
      })
    ).toBe(false)

    // 2) Watched Lark persistence blocks its own scope until enqueueFilled settles.
    const watchedGate = Promise.withResolvers<boolean>()
    const watchedQueue = new LocalTurnReplyQueue({
      journal: () => ({
        readOnly: false,
        read: async () => [],
        readOwed: async () => [],
        fillOutcomes: async () => true,
        sent: async () => undefined,
        enqueueFilled: async () => watchedGate.promise
      }),
      retryBaseMs: 50
    })
    const larkEvent: Extract<ConversationEvent, { kind: 'turn-ended' }> = {
      ...reportEvent('Watched Lark reply', 2_000, 'cli_app1:dm:oc_chat1'),
      conversation: { source: 'lark', externalId: 'cli_app1:dm:oc_chat1' }
    }
    const persisting = watchedQueue.persistWatched(larkEvent)
    expect(
      watchedQueue.hasPendingFor({
        sessionId: SESSION_ID,
        conversation: larkEvent.conversation
      })
    ).toBe(true)
    expect(
      watchedQueue.hasPendingFor({
        sessionId: otherSession,
        conversation: { source: 'lark', externalId: 'cli_app1:dm:oc_chat2' }
      })
    ).toBe(false)

    watchedGate.resolve(true)
    expect(await persisting).toBe(true)
    expect(
      watchedQueue.hasPendingFor({
        sessionId: SESSION_ID,
        conversation: larkEvent.conversation
      })
    ).toBe(false)

    queue.dispose()
    watchedQueue.dispose()
  })
})
