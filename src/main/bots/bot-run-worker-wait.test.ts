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
const WORKER_ID = '00000000-0000-4000-8000-000000000022'
const row = (
  id: string,
  body: AgentJournalRenderItem['body'],
  turnItemId?: string
): AgentJournalRenderItem => ({
  itemId: id,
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
const workerFrom = (messageId: string) => ({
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
    messages: [{ messageId, runId: 'r1', from: 'dispatch:d-1' }]
  }
})
const mailRow = (id: string, messageId: string) =>
  row(id, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Reported.' }],
    from: workerFrom(messageId)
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
const doneTurn = (
  turnId: string,
  extra: Partial<AgentJournalTurnLifecycle> = {}
): AgentJournalTurnLifecycle => ({
  turnId,
  state: 'completed',
  outcome: 'success',
  startedAt: 1_000,
  completedAt: 2_000,
  ...extra
})

describe('STA-26075 PR 2b settle rule, attribution, alerts and restart continuation', () => {
  afterEach(() => vi.useRealTimers())

  it('holds on workers/mail/pending submissions, chains nested wakes and restart continuations, and drops Turn 1 fallback', () => {
    const t1 = doneTurn('t1', { userItemId: agentJournalSubmissionKey('run-msg') })
    const sent = { itemId: 'turn-1', turn: t1 }
    const base = {
      submissions: [sub('run-msg')],
      items: [turnRow('turn-1', t1), replyRow('a-1', 'turn-1', 'Started worker.')]
    }
    const res = resolveRunBackgroundWork
    const none = {
      backgroundBlocking: false,
      workerActivity: 'none' as const,
      hasUnreadOrQueuedMail: false,
      matchedMailMessageIds: new Set<string>()
    }
    expect(res(base, sent, { ...none, workerActivity: 'working' })).toMatchObject({
      waiting: true,
      workers: 'working'
    })
    expect(res(base, sent, { ...none, hasUnreadOrQueuedMail: true })).toMatchObject({
      waiting: true,
      workers: null
    })

    const wakeOpener = agentJournalSubmissionKey('mail-1')
    const m1 = { ...none, matchedMailMessageIds: new Set(['m1']) }
    expect(
      res(
        {
          submissions: [sub('run-msg'), sub('mail-1')],
          items: [...base.items, mailRow(wakeOpener, 'm1')]
        },
        sent,
        m1
      )
    ).toMatchObject({ waiting: true, turnItemId: 'turn-1' })

    const t2 = doneTurn('t2', { userItemId: wakeOpener, startedAt: 5_000, completedAt: 6_000 })
    const withWake = {
      submissions: [sub('run-msg'), sub('mail-1', 'turn-2')],
      items: [
        ...base.items,
        mailRow(wakeOpener, 'm1'),
        turnRow('turn-2', t2),
        replyRow('a-2', 'turn-2', 'Review done.')
      ]
    }
    expect(res(withWake, sent, { ...m1, workerActivity: 'idle' })).toEqual({
      outcome: 'success',
      message: 'Review done.'
    })
    const t3 = doneTurn('t3', { originTurnItemId: 'turn-2', startedAt: 7_000, completedAt: 8_000 })
    const nested = {
      submissions: withWake.submissions,
      items: [...withWake.items, turnRow('turn-3', t3), replyRow('a-3', 'turn-3', 'Nested done.')]
    }
    expect(res(nested, sent, m1)).toEqual({ outcome: 'success', message: 'Nested done.' })
    // A5: empty wake never falls back to Turn 1's hand-off line.
    expect(res({ ...withWake, items: withWake.items.slice(0, -1) }, sent, m1)).toEqual({
      outcome: 'success',
      message: ''
    })

    const cut: AgentJournalTurnLifecycle = { ...t1, state: 'interrupted', outcome: undefined }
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
    const cutSent = { itemId: 'turn-1', turn: cut }
    const contHead = [turnRow('turn-1', cut), contOpener]
    expect(
      res(
        { submissions: [sub('run-msg')], items: [...contHead, turnRow('turn-2', contRun)] },
        cutSent,
        none
      )
    ).toMatchObject({ waiting: true })
    const contDone = doneTurn('t2', { userItemId: contId, startedAt: 3_000, completedAt: 4_000 })
    expect(
      res(
        {
          submissions: [sub('run-msg')],
          items: [
            ...contHead,
            turnRow('turn-2', contDone),
            replyRow('a-2', 'turn-2', 'After restart.')
          ]
        },
        cutSent,
        none
      )
    ).toEqual({ outcome: 'success', message: 'After restart.' })
  })

  it('alerts at 6h and 15m on read error, polls every 10s, delivers late answer, and wakes on closed chat', async () => {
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
      turnRow(
        'turn-1',
        doneTurn('t1', {
          userItemId: agentJournalSubmissionKey('run-msg'),
          startedAt: 9_000,
          completedAt: 10_000
        })
      ),
      replyRow('a-1', 'turn-1', 'Handed off.')
    ]
    const awakeHost = {
      subscribeTurnCompletions: () => () => {},
      subscribe: async (l: { emit: (e: { type: string }) => void }) => (
        (emitSub = l.emit),
        () => {}
      ),
      currentWork: async () => null,
      journalReads: async () =>
        closed
          ? Promise.reject(new Error('journal_closed'))
          : {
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
    const alerts: string[] = []
    let settled = false
    const runWatch = (readWorkers: () => Promise<BotRunWorkersSnapshot>) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host implements BotTurnHost surface.
      watchBotTurnEnds(awakeHost as never, {
        waitForBackgroundWork: true,
        power: { awakeNow: () => awake, wallNow: () => wall },
        readWorkers
      }).next(
        { sessionId: SESSION_ID, clientMessageId: 'run-msg', fingerprint: 'fp' },
        { onStillWaiting: (id) => alerts.push(id) }
      )
    const endedPromise = runWatch(
      async () => ((reads += 1), snap === 'throw' ? Promise.reject(new Error('down')) : snap)
    ).finally(() => (settled = true))
    await vi.advanceTimersByTimeAsync(CONVERSATION_WORKERS_POLL_MS * 2 + 100)
    expect([settled, reads >= 3, alerts]).toEqual([false, true, []])
    awake = CONVERSATION_WORKERS_MAX_RUNNING_MS
    wall += CONVERSATION_WORKERS_MAX_RUNNING_MS
    await vi.advanceTimersByTimeAsync(35_000)
    expect([settled, alerts]).toEqual([false, ['turn-1']])

    const lateOpener = agentJournalSubmissionKey('mail-late')
    items.push(
      mailRow(lateOpener, 'm-late'),
      turnRow(
        'turn-2',
        doneTurn('t2', { userItemId: lateOpener, startedAt: wall, completedAt: wall + 100 })
      ),
      replyRow('a-2', 'turn-2', 'Late answer.')
    )
    snap = {
      workerActivity: 'none',
      matchedMailMessageIds: new Set(['m-late']),
      hasUnreadMail: false
    }
    emitSub?.({ type: 'reset' })
    await vi.advanceTimersByTimeAsync(2_100)
    expect(await endedPromise).toEqual({ outcome: 'success', message: 'Late answer.' })

    awake = 0
    wall = 10_000
    items.length = 2
    alerts.length = 0
    let failReads = 0
    const ended2 = runWatch(() => ((failReads += 1), Promise.reject(new Error('down'))))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(failReads).toBeLessThanOrEqual(8)
    awake = CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
    wall += CONVERSATION_WORKERS_MAX_UNVERIFIABLE_MS
    await vi.advanceTimersByTimeAsync(35_000)
    const readsAtAlert = failReads
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect([alerts, failReads]).toEqual([['turn-1'], readsAtAlert])
    closed = true
    emitSub?.({ type: 'end' })
    await vi.advanceTimersByTimeAsync(50)
    expect(await ended2).toEqual({ unavailable: 'unread' })
  })

  it('attributes SQLite worker mail, stamps ACP wake originTurn, and falls through to run place in thread chats', () => {
    const db = new OrchestrationDb(':memory:')
    try {
      const since = sqliteUtcDateTime(Date.now() - 60_000)
      const run = db.createRun({
        objective: 'Check',
        coordinatorHandle: null,
        coordinatorPaneKey: null
      })
      const task = db.createTask({ runId: run.id, taskTitle: 'Review', spec: 'Review' })
      if (!isOrcaSessionId(SESSION_ID) || !isOrcaSessionId(WORKER_ID)) {
        throw new Error('invalid id')
      }
      const d = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: formatOrcaSessionAddress(WORKER_ID),
        creator: { kind: 'session', orcaSessionId: SESSION_ID },
        maxDepth: 3
      })
      const cands = readConnectorWorkerCandidates(db, [SESSION_ID], Date.now(), since).candidates
      expect(cands.map((c) => c.row.dispatchId)).toEqual([d.id])
      expect(readConnectorWorkerCandidates(db, [SESSION_ID], Date.now()).candidates).toEqual([])
      const msg = (
        id: string,
        from: string,
        type: 'worker_done' | 'escalation',
        payload?: string
      ) =>
        db.insertMessage({
          id,
          runId: run.id,
          from,
          to: `run:${run.id}`,
          subject: id,
          body: id,
          type,
          payload
        })
      msg('m1', `dispatch:${d.id}`, 'worker_done')
      msg('m2', 'orca:worker-stop', 'escalation', JSON.stringify({ dispatchId: d.id }))
      const mail = readBotRunWorkerMail(db, {
        sessionId: SESSION_ID,
        since,
        messageIds: ['m1', 'm2']
      })
      expect([mail.hasDispatches, mail.hasUnreadMail, mail.matchedMessageIds.sort()]).toEqual([
        true,
        true,
        ['m1', 'm2']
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
    const update = {
      sessionId: 'acp-1',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done!' } }
    }
    expect(
      t.notification('session/update', update, 300).find((e) => e.type === 'turn.open')
    ).toMatchObject({ originTurn: 'prompt:msg-1' })

    const release = registerSettlingBotRunPlace(
      SESSION_ID,
      botRunResultPlaceText('new', 'thread', { source: 'slack', externalId: 'T1' })
    )
    try {
      const link = {
        source: 'slack' as const,
        externalId: 'T1',
        sessionId: SESSION_ID,
        agent: 'claude' as const,
        paneKey: 'p1',
        createdAt: 1
      }
      const store = {
        getRepos: () => [],
        getAllWorktreeMeta: () => ({ ws1: { externalConversations: [link] } }),
        getWorktreeMeta: () => undefined,
        setWorktreeMeta: () => {},
        getFolderWorkspaces: () => []
      }
      expect(chatMailPlace(store, SESSION_ID, workerFrom('m1'))).toEqual({
        place: 'the Slack conversation that woke you',
        answersThere: true,
        runResult: true
      })
    } finally {
      release()
    }
  })
})
