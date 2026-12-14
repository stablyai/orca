import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../shared/agent-session/identity/orca-session-address'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalTurnLifecycle
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_RESTART_CONTINUATION_MESSAGE } from '../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { GENERIC_ACP_DIALECT } from '../acp/acp-dialects/acp-dialect'
import {
  CONVERSATION_WORKERS_MAX_RUNNING_MS,
  CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS,
  CONVERSATION_WORKERS_POLL_MS
} from '../external-conversations/external-conversation-workers'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  readBotRunWorkerMail,
  readConnectorWorkerCandidates,
  sqliteUtcDateTime
} from '../runtime/orchestration/db/connector-workers/connector-worker-candidates'
import {
  botRunResultPlaceText,
  chatMailPlace,
  registerSettlingBotRunPlace
} from '../external-conversations/external-conversation-links'
import { resolveRunBackgroundWork } from './bot-run-background-work'
import { watchBotTurnEnds, type BotRunWorkersSnapshot } from './bot-run-turn-watch'

const SESSION_ID = '00000000-0000-4000-8000-000000000011'
const WORKER_SESSION_ID = '00000000-0000-4000-8000-000000000022'

const row = (
  itemId: string,
  body: AgentJournalRenderItem['body'],
  turnItemId?: string
): AgentJournalRenderItem => ({
  itemId,
  revision: 1,
  sequence: 1,
  observedAt: 1_000,
  turnScope: turnItemId ? { kind: 'turn', turnItemId } : { kind: 'thread' },
  body
})
const turnRow = (
  id: string,
  turn: Partial<AgentJournalTurnLifecycle> & { state: AgentJournalTurnLifecycle['state'] }
) => row(id, { kind: 'turn', turnId: turn.turnId ?? id, ...turn })
const replyRow = (id: string, turnId: string, text: string) =>
  row(id, { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }, turnId)
const mailRow = (id: string, messageId: string) =>
  row(id, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Worker reported.' }],
    from: {
      kind: 'agent',
      senders: [
        {
          party: { address: 'dispatch:d-1', terminalHandle: null, orcaSessionId: null },
          name: 'W',
          relation: 'worker'
        }
      ],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:r1',
        dispatchId: null,
        messages: [{ messageId, runId: 'r1', from: 'dispatch:d-1' }]
      }
    }
  })
const sub = (clientMessageId: string, turnItemId?: string) => ({
  clientMessageId,
  fence: 1,
  payloadFingerprint: 'fp',
  dispatchState: 'accepted' as const,
  providerItemId: null,
  reason: null,
  submittedAt: 1_000,
  resolvedAt: 1_000,
  ...(turnItemId ? { answeredInTurn: { turnItemId, via: 'start' as const } } : {})
})

describe('STA-26075 PR 2b settle rule, attribution, alerts and restart continuation', () => {
  afterEach(() => vi.useRealTimers())

  it('holds on workers/mail, attributes mail wakes, drops Turn 1 fallback on empty wake, and follows restart continuations', () => {
    const t1: AgentJournalTurnLifecycle = {
      turnId: 't1',
      state: 'completed',
      outcome: 'success',
      userItemId: agentJournalSubmissionKey('run-msg'),
      startedAt: 1_000,
      completedAt: 2_000
    }
    const sent = { itemId: 'turn-1', turn: t1 }
    const base = {
      submissions: [sub('run-msg')],
      items: [turnRow('turn-1', t1), replyRow('a-1', 'turn-1', 'Started a reviewer.')]
    }
    const st = {
      backgroundBlocking: false,
      workerActivity: 'working' as const,
      hasUnreadOrQueuedMail: false,
      matchedMailMessageIds: new Set<string>()
    }
    expect(resolveRunBackgroundWork(base, sent, st)).toMatchObject({
      waiting: true,
      workers: 'working'
    })
    expect(
      resolveRunBackgroundWork(base, sent, {
        ...st,
        workerActivity: 'none',
        hasUnreadOrQueuedMail: true
      })
    ).toMatchObject({ waiting: true, workers: null })

    // Pending/accepted mail submission holds before its wake turn opens (no Turn 1 race).
    const wakeOpener = agentJournalSubmissionKey('mail-1')
    expect(
      resolveRunBackgroundWork(
        {
          submissions: [sub('run-msg'), sub('mail-1')],
          items: [...base.items, mailRow(wakeOpener, 'msg-done')]
        },
        sent,
        { ...st, workerActivity: 'none', matchedMailMessageIds: new Set(['msg-done']) }
      )
    ).toMatchObject({ waiting: true, turnItemId: 'turn-1' })

    const t2: AgentJournalTurnLifecycle = {
      turnId: 't2',
      state: 'completed',
      outcome: 'success',
      userItemId: wakeOpener,
      startedAt: 5_000,
      completedAt: 6_000
    }
    const withWake = {
      submissions: [sub('run-msg'), sub('mail-1', 'turn-2')],
      items: [
        ...base.items,
        mailRow(wakeOpener, 'msg-done'),
        turnRow('turn-2', t2),
        replyRow('a-2', 'turn-2', 'Review complete.')
      ]
    }
    expect(
      resolveRunBackgroundWork(withWake, sent, {
        ...st,
        workerActivity: 'idle',
        matchedMailMessageIds: new Set(['msg-done'])
      })
    ).toEqual({ outcome: 'success', message: 'Review complete.' })
    // Reactive background-task wake rooted at a mail-wake turn (Turn 2) joins the chain.
    const t3: AgentJournalTurnLifecycle = {
      turnId: 't3',
      state: 'completed',
      outcome: 'success',
      originTurnItemId: 'turn-2',
      startedAt: 7_000,
      completedAt: 8_000
    }
    expect(
      resolveRunBackgroundWork(
        {
          submissions: withWake.submissions,
          items: [
            ...withWake.items,
            turnRow('turn-3', t3),
            replyRow('a-3', 'turn-3', 'Nested task done.')
          ]
        },
        sent,
        { ...st, workerActivity: 'none', matchedMailMessageIds: new Set(['msg-done']) }
      )
    ).toEqual({ outcome: 'success', message: 'Nested task done.' })
    expect(
      resolveRunBackgroundWork(
        { submissions: withWake.submissions, items: withWake.items.slice(0, -1) },
        sent,
        {
          ...st,
          workerActivity: 'none',
          matchedMailMessageIds: new Set(['msg-done'])
        }
      )
    ).toEqual({ outcome: 'success', message: '' })

    const cut: AgentJournalTurnLifecycle = {
      turnId: 't1',
      state: 'interrupted',
      userItemId: agentJournalSubmissionKey('run-msg'),
      startedAt: 1_000,
      completedAt: 2_000
    }
    const contId = agentJournalSubmissionKey('1700000000000-0123456789abcdef0123456789abcdef')
    const contOpener = row(contId, {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: AGENT_SESSION_RESTART_CONTINUATION_MESSAGE }]
    })
    const contRun: AgentJournalTurnLifecycle = {
      turnId: 't2',
      state: 'running',
      userItemId: contId,
      startedAt: 3_000
    }
    expect(
      resolveRunBackgroundWork(
        {
          submissions: [sub('run-msg')],
          items: [turnRow('turn-1', cut), contOpener, turnRow('turn-2', contRun)]
        },
        { itemId: 'turn-1', turn: cut },
        { ...st, workerActivity: 'none' }
      )
    ).toMatchObject({ waiting: true })
    expect(
      resolveRunBackgroundWork(
        {
          submissions: [sub('run-msg')],
          items: [
            turnRow('turn-1', cut),
            contOpener,
            turnRow('turn-2', {
              ...contRun,
              state: 'completed',
              outcome: 'success',
              completedAt: 4_000
            }),
            replyRow('a-2', 'turn-2', 'Finished after restart.')
          ]
        },
        { itemId: 'turn-1', turn: cut },
        { ...st, workerActivity: 'none' }
      )
    ).toEqual({ outcome: 'success', message: 'Finished after restart.' })
  })

  it('alerts past 6h and 15m on read error, polls every 10s, delivers late answer, and wakes on closed chat', async () => {
    vi.useFakeTimers()
    let awake = 0
    let wall = 10_000
    let snap: BotRunWorkersSnapshot | 'throw' = {
      workerActivity: 'working',
      matchedMailMessageIds: new Set(),
      hasUnreadMail: false
    }
    let reads = 0
    let emitSub: ((e: { type: string }) => void) | undefined
    let closed = false
    const items = [
      turnRow('turn-1', {
        turnId: 't1',
        state: 'completed',
        outcome: 'success',
        userItemId: agentJournalSubmissionKey('run-msg'),
        startedAt: 9_000,
        completedAt: 10_000
      }),
      replyRow('a-1', 'turn-1', 'Handed off.')
    ]
    const host = {
      subscribeTurnCompletions: () => () => {},
      subscribe: async (l: { emit: (e: { type: string }) => void }) => (
        (emitSub = l.emit),
        () => {}
      ),
      currentWork: async () => null,
      journalReads: async () => {
        if (closed) {
          throw new Error('journal_closed')
        }
        return {
          queue: async () => ({ kind: 'get' as const, card: null }),
          operationWindow: async () => ({
            snapshot: {
              sessionId: SESSION_ID,
              cursor: { epoch: 'e', sequence: items.length },
              items: [...items],
              submissions: [sub('run-msg')]
            }
          })
        }
      }
    }
    const alerts: string[] = []
    let settled = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements BotTurnHost surface.
    const endedPromise = watchBotTurnEnds(host as never, {
      waitForBackgroundWork: true,
      power: { awakeNow: () => awake, wallNow: () => wall },
      readWorkers: async () => {
        reads += 1
        if (snap === 'throw') {
          throw new Error('reader down')
        }
        return snap
      }
    })
      .next(
        { sessionId: SESSION_ID, clientMessageId: 'run-msg', fingerprint: 'fp' },
        { onStillWaiting: (id) => alerts.push(id) }
      )
      .finally(() => (settled = true))
    await vi.advanceTimersByTimeAsync(CONVERSATION_WORKERS_POLL_MS * 2 + 100)
    expect([settled, reads >= 3, alerts]).toEqual([false, true, []])

    awake = CONVERSATION_WORKERS_MAX_RUNNING_MS
    wall += CONVERSATION_WORKERS_MAX_RUNNING_MS
    await vi.advanceTimersByTimeAsync(35_000)
    expect([settled, alerts]).toEqual([false, ['turn-1']])

    const lateOpener = agentJournalSubmissionKey('mail-late')
    items.push(
      mailRow(lateOpener, 'msg-late'),
      turnRow('turn-2', {
        turnId: 't2',
        state: 'completed',
        outcome: 'success',
        userItemId: lateOpener,
        startedAt: wall,
        completedAt: wall + 100
      }),
      replyRow('a-2', 'turn-2', 'Late worker answer.')
    )
    snap = {
      workerActivity: 'none',
      matchedMailMessageIds: new Set(['msg-late']),
      hasUnreadMail: false
    }
    await vi.advanceTimersByTimeAsync(CONVERSATION_WORKERS_POLL_MS + 100)
    expect(await endedPromise).toEqual({ outcome: 'success', message: 'Late worker answer.' })

    // A4 + A3: reader error counts as unverifiable (15m alert), then chat close ends unread.
    awake = 0
    wall = 10_000
    items.length = 2
    snap = 'throw'
    const errAlerts: string[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements BotTurnHost surface.
    const ended2 = watchBotTurnEnds(host as never, {
      waitForBackgroundWork: true,
      power: { awakeNow: () => awake, wallNow: () => wall },
      readWorkers: () => Promise.reject(new Error('reader down'))
    }).next(
      { sessionId: SESSION_ID, clientMessageId: 'run-msg', fingerprint: 'fp' },
      { onStillWaiting: (id) => errAlerts.push(id) }
    )
    await vi.advanceTimersByTimeAsync(0)
    awake = CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
    wall += CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
    await vi.advanceTimersByTimeAsync(35_000)
    expect(errAlerts).toEqual(['turn-1'])
    closed = true
    emitSub?.({ type: 'end' })
    await vi.advanceTimersByTimeAsync(50)
    expect(await ended2).toEqual({ unavailable: 'unread' })
  })

  it('attributes SQLite worker mail, widens blocking, and stamps ACP wake originTurn', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const since = sqliteUtcDateTime(Date.now() - 60_000)
      const run = db.createRun({
        objective: 'Check',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      const task = db.createTask({ runId: run.id, taskTitle: 'Review', spec: 'Review' })
      if (!isOrcaSessionId(SESSION_ID) || !isOrcaSessionId(WORKER_SESSION_ID)) {
        throw new Error('invalid id')
      }
      const d = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: formatOrcaSessionAddress(WORKER_SESSION_ID),
        creator: { kind: 'session', orcaSessionId: SESSION_ID },
        maxDepth: 3
      })
      expect(
        readConnectorWorkerCandidates(db, [SESSION_ID], Date.now(), since).candidates.map(
          (c) => c.row.dispatchId
        )
      ).toEqual([d.id])
      expect(readConnectorWorkerCandidates(db, [SESSION_ID], Date.now()).candidates).toEqual([])
      db.insertMessage({
        id: 'm-done',
        runId: run.id,
        from: `dispatch:${d.id}`,
        to: `run:${run.id}`,
        subject: 'Done',
        body: 'OK',
        type: 'worker_done'
      })
      db.insertMessage({
        id: 'm-stop',
        runId: run.id,
        from: 'orca:worker-stop',
        to: `run:${run.id}`,
        subject: 'Stop',
        body: 'Rest',
        type: 'escalation',
        payload: JSON.stringify({ dispatchId: d.id })
      })
      const mail = readBotRunWorkerMail(db, {
        sessionId: SESSION_ID,
        since,
        messageIds: ['m-done', 'm-stop']
      })
      expect([mail.hasDispatches, mail.hasUnreadMail, new Set(mail.matchedMessageIds)]).toEqual([
        true,
        true,
        new Set(['m-done', 'm-stop'])
      ])
    } finally {
      db.close()
    }
    const t = new AcpTimelineTranslator({
      sessionId: 'acp-1',
      dialect: { ...GENERIC_ACP_DIALECT, reactiveWakeups: true }
    })
    t.openPrompt('msg-1', 100)
    t.promptResult('msg-1', { stopReason: 'end_turn' }, 200)
    const wake = t.notification(
      'session/update',
      {
        sessionId: 'acp-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done!' } }
      },
      300
    )
    expect(wake.find((e) => e.type === 'turn.open')).toMatchObject({
      type: 'turn.open',
      originTurn: 'prompt:msg-1'
    })
    // Thread-linked chat falls through to settlingBotRunPlaces when worker mail is not a connector report.
    const release = registerSettlingBotRunPlace(
      SESSION_ID,
      botRunResultPlaceText('new', 'thread', { source: 'slack', externalId: 'T1' })
    )
    try {
      const store = {
        getRepos: () => [],
        getAllWorktreeMeta: () => ({
          ws1: {
            externalConversations: [
              {
                source: 'slack',
                externalId: 'T1',
                sessionId: SESSION_ID,
                agent: 'claude',
                paneKey: 'p1',
                createdAt: 1
              }
            ]
          }
        }),
        getWorktreeMeta: () => undefined,
        setWorktreeMeta: () => {},
        getFolderWorkspaces: () => []
      }
      const workerFrom = {
        kind: 'agent' as const,
        senders: [
          {
            party: { address: 'dispatch:d-1', terminalHandle: null, orcaSessionId: null },
            name: 'W',
            relation: 'worker' as const
          }
        ],
        orchestration: {
          message: 'mail-notice' as const,
          mailbox: 'run:r1',
          dispatchId: null,
          messages: [{ messageId: 'm1', runId: 'r1', from: 'dispatch:d-1' }]
        }
      }
      expect(chatMailPlace(store, SESSION_ID, workerFrom)).toEqual({
        place: 'the Slack conversation that woke you',
        answersThere: true,
        runResult: true
      })
    } finally {
      release()
    }
  })
})
