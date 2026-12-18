import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import type { JournalConnectorFilledReply } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  chatPaneKey,
  type ConversationChat,
  type ConversationChatHost
} from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ConversationEvent } from './external-conversation-events'
import type { ExternalConversationLinkStore } from './external-conversation-links'
import { ExternalConversationSeam } from './external-conversation-seam'
import { emitEndedTurn, LocalTurnReplyQueue } from './local-turn-reply-queue'

const SESSION_ID = 'sess-local-report-1'
const PANE_KEY = chatPaneKey(SESSION_ID)
const FOLDER_ID = 'folder-local-report'
const WORKTREE_ID = 'wt-local-report'
const CURSOR = { sequence: 10, epoch: 'ep-1' }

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

  it('writes desktop worker reports while unwatched (before first watch and after release), skips stamped turns, and keeps mid-turn steering immediate', async () => {
    const db = new OrchestrationDb(':memory:')
    const folder = { id: FOLDER_ID, externalConversations: [{ ...IMESSAGE_LINK }] }
    const store: ExternalConversationLinkStore = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: (id) => (id === FOLDER_ID ? folder : undefined),
      updateFolderWorkspace: () => {}
    }

    type CompletionEmit = (event: {
      type: 'completion'
      completion: {
        sessionId: string
        turnId: string
        outcome: AgentJournalTurnOutcome
        completedAt: number
        journalCursor: typeof CURSOR
      }
    }) => void
    const completionListeners = new Set<CompletionEmit>()
    let journalItems: AgentJournalRenderItem[] = []
    const deliveredTexts: string[] = []

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only ConversationChat methods used by ExternalConversationSeam.
    const chat = {
      deps: {
        store: {
          getConversation: (sessionId: string) =>
            sessionId === SESSION_ID ? { currentFence: 1, provider: 'claude' } : null
        }
      },
      send: async (
        _caller: unknown,
        input: {
          body?: { blocks?: readonly { type: string; text?: string }[] }
          beforeRun?: () => void
        }
      ) => {
        input.beforeRun?.()
        for (const block of input.body?.blocks ?? []) {
          if (block.type === 'text' && block.text) {
            deliveredTexts.push(block.text)
          }
        }
        return { ok: true as const, value: {} }
      },
      conversation: async () => ({
        journal: { queuedMessages: { returned: async () => [] } }
      }),
      publishedWork: () => ({ working: true, activeTurnOpener: null, actionablePrompts: [] }),
      subscribeTurnCompletions: (sub: { emit: CompletionEmit }) => {
        completionListeners.add(sub.emit)
        return () => completionListeners.delete(sub.emit)
      },
      journalReads: async () => ({
        operationWindow: async () => ({
          snapshot: { items: journalItems, submissions: [], cursor: CURSOR }
        }),
        canonicalItemIds: async (ids: readonly string[]) =>
          ids.map((itemId) => ({ itemId, canonicalItemId: itemId }))
      })
    } as unknown as ConversationChat

    const chatHost: ConversationChatHost = {
      current: () => chat,
      ensure: async () => chat,
      onChanged: () => () => {}
    }

    const savedRows: JournalConnectorFilledReply[] = []
    const blockReportSave = Promise.withResolvers<boolean>()
    let blockNextSave = false
    const journal: ConnectorReplyJournal = {
      read: async () => [],
      readOwed: async () => [],
      fillOutcomes: async () => true,
      sent: async () => undefined,
      enqueueFilled: async (entry) => {
        if (blockNextSave) {
          blockNextSave = false
          await blockReportSave.promise
        }
        savedRows.push(entry)
        return true
      }
    }
    const queue = new LocalTurnReplyQueue({ journal: () => journal })
    const seam = new ExternalConversationSeam({
      store,
      receipts: new DeliveryReceipts(() => db),
      onWorkspaceRemoved: () => () => {},
      readHookRow: () => null,
      onAgentPaneChange: () => () => {},
      unwatchedChatHost: chatHost,
      enqueueLocalTurnReply: (event) => queue.enqueue(event)
    })

    const emitReportTurn = (turnId: string, assistantText: string, at: number, stamped = false) => {
      const opener: AgentJournalRenderItem = stamped
        ? {
            itemId: `u-${turnId}`,
            revision: 1,
            sequence: 1,
            observedAt: at - 500,
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'Owner ask' }],
              connectorDelivery: {
                account: IMESSAGE_LINK.externalId,
                deliveryId: `d-${turnId}`,
                conversation: { source: 'imessage', externalId: IMESSAGE_LINK.externalId }
              }
            }
          }
        : {
            itemId: `u-${turnId}`,
            revision: 1,
            sequence: 1,
            observedAt: at - 500,
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: 'Worker finished' }],
              from: {
                kind: 'agent',
                orchestration: {
                  message: 'mail-notice',
                  mailbox: 'run:r1',
                  dispatchId: null,
                  messages: []
                },
                senders: [
                  {
                    party: { address: 'worker:1', terminalHandle: null, topoSessionId: null },
                    name: 'Worker',
                    relation: 'worker',
                    toConversation: true
                  }
                ]
              }
            }
          }
      journalItems = [
        opener,
        {
          itemId: `a-${turnId}`,
          revision: 1,
          sequence: 2,
          observedAt: at,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: assistantText }]
          },
          turnScope: { kind: 'turn', turnItemId: `t-${turnId}` }
        },
        {
          itemId: `t-${turnId}`,
          revision: 2,
          sequence: 3,
          observedAt: at,
          body: {
            kind: 'turn',
            turnId,
            state: 'completed',
            outcome: 'success',
            startedAt: at - 500,
            completedAt: at,
            userItemId: `u-${turnId}`
          }
        }
      ]
      for (const listener of completionListeners) {
        listener({
          type: 'completion',
          completion: {
            sessionId: SESSION_ID,
            turnId,
            outcome: 'success',
            completedAt: at,
            journalCursor: CURSOR
          }
        })
      }
    }

    try {
      // 1) Report ends BEFORE any watcher has ever attached.
      emitReportTurn('t1', 'Report before first watch', 1_700_000_001_000)
      await vi.waitFor(() => expect(savedRows).toHaveLength(1))
      expect(savedRows[0]?.prose).toBe('Report before first watch')

      // 2) Outbox-stamped turn ending while unwatched is NOT duplicated as a report row.
      emitReportTurn('t2', 'Stamped reply', 1_700_000_002_000, true)
      await Promise.resolve()
      await Promise.resolve()
      expect(savedRows).toHaveLength(1)

      // 3) Watch attaches: report is written to outbox AND watcher gets stateOnly: true.
      const watchedEvents: ConversationEvent[] = []
      const release = seam.watch({ chat: chatHost }, (ev) => {
        if (ev.kind !== 'snapshot') {
          watchedEvents.push(ev)
        }
      })
      emitReportTurn('t3', 'Report while watched', 1_700_000_003_000)
      await vi.waitFor(() => expect(savedRows).toHaveLength(2))
      expect(savedRows[1]?.prose).toBe('Report while watched')
      expect(watchedEvents.some((e) => e.kind === 'turn-ended' && e.stateOnly === true)).toBe(true)

      // 4) Last watcher releases; report ends with 0 watchers alive, and mid-turn steering is NOT blocked behind report save.
      release()
      blockNextSave = true
      emitReportTurn('t4', 'Report after bridge stopped', 1_700_000_004_000)
      await vi.waitFor(() => expect(queue.pendingCount).toBe(1))
      const steer = await seam.send(
        {
          chat: chatHost,
          bots: {
            refusal: () => null,
            open: async () => ({
              worktreeId: WORKTREE_ID,
              sessionId: SESSION_ID,
              agent: 'claude'
            }),
            workLinks: async () => []
          }
        },
        { source: 'imessage', externalId: IMESSAGE_LINK.externalId },
        'd-steer-1',
        { text: 'Steer immediately while report save is pending' }
      )
      expect(steer.outcome).toBe('accepted')
      expect(deliveredTexts).toEqual(['Steer immediately while report save is pending'])
      blockReportSave.resolve(true)
      await vi.waitFor(() => expect(savedRows).toHaveLength(3))
      expect(savedRows[2]?.prose).toBe('Report after bridge stopped')
    } finally {
      seam.dispose('connectors_disabled')
      queue.dispose()
      db.close()
    }
  })
})
