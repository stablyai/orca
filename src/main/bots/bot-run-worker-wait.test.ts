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
const mailRow = (id: string, messageId: string) =>
  row(id, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Reported.' }],
    from: {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'run:r1',
        dispatchId: null,
        messages: [{ messageId, runId: 'r1', from: 'dispatch:d-1' }]
      }
    }
  })
const sub = (clientMessageId: string, providerItemId: string | null = null) => ({
  clientMessageId,
  fence: 1,
  payloadFingerprint: 'fp',
  dispatchState: 'accepted' as const,
  providerItemId,
  reason: null,
  submittedAt: 1_000,
  resolvedAt: 1_000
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
    const t2 = doneTurn('t2', { userItemId: 'claude:p2', startedAt: 5_000, completedAt: 6_000 })
    const withWake = {
      submissions: [sub('run-msg'), sub('mail-1', 'claude:p2')],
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
    expect(
      res(
        {
          ...withWake,
          items: [...withWake.items, turnRow('turn-3', t3), replyRow('a-3', 'turn-3', 'Nested.')]
        },
        sent,
        m1
      )
    ).toEqual({ outcome: 'success', message: 'Nested.' })
    expect(res({ ...withWake, items: withWake.items.slice(0, -1) }, sent, m1)).toEqual({
      outcome: 'success',
      message: ''
    })
    const cut: AgentJournalTurnLifecycle = { ...t1, state: 'interrupted', outcome: undefined }
    const contId = agentJournalSubmissionKey('1700000000000-0123456789abcdef0123456789abcdef')
    const contHead = [
      turnRow('turn-1', cut),
      row(contId, {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: AGENT_SESSION_RESTART_CONTINUATION_MESSAGE }]
      })
    ]
    const cutSent = { itemId: 'turn-1', turn: cut }
    const contDone = doneTurn('t2', { userItemId: contId, startedAt: 3_000, completedAt: 4_000 })
    expect(
      res(
        {
          submissions: [sub('run-msg')],
          items: [...contHead, turnRow('turn-2', { ...contDone, state: 'running' })]
        },
        cutSent,
        none
      )
    ).toMatchObject({ waiting: true })
    expect(
      res(
        {
          submissions: [sub('run-msg')],
          items: [...contHead, turnRow('turn-2', contDone), replyRow('a-2', 'turn-2', 'After.')]
        },
        cutSent,
        none
      )
    ).toEqual({ outcome: 'success', message: 'After.' })
  })

  it('alerts at 6h and 15m on read error, polls every 10s, delivers late answer, and wakes on closed chat', async () => {
    vi.useFakeTimers()
    let [awake, wall, reads, closed, settled] = [0, 10_000, 0, false, false]
    let snap: BotRunWorkersSnapshot = {
      workerActivity: 'working',
      matchedMailMessageIds: new Set(),
      hasUnreadMail: false
    }
    let emitSub: ((e: { type: string }) => void) | undefined
    const t1 = doneTurn('t1', {
      userItemId: agentJournalSubmissionKey('run-msg'),
      startedAt: 9_000,
      completedAt: 10_000
    })
    const items = [turnRow('turn-1', t1), replyRow('a-1', 'turn-1', 'Handed off.')]
    const opWin = async () => ({
      snapshot: {
        sessionId: SESSION_ID,
        cursor: { epoch: 'e', sequence: items.length },
        items: [...items],
        submissions: [sub('run-msg')]
      }
    })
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
          : { queue: async () => ({ kind: 'get' as const, card: null }), operationWindow: opWin }
    }
    const alerts: string[] = []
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
    const endedPromise = runWatch(async () => ((reads += 1), snap)).finally(() => (settled = true))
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

  it('attributes SQLite worker mail and open dispatches', () => {
    const db = new OrchestrationDb(':memory:')
    const since = sqliteUtcDateTime(Date.now() - 60_000)
    const run = db.createRun({ objective: 'C', coordinatorHandle: null, coordinatorPaneKey: null })
    const task = db.createTask({ runId: run.id, taskTitle: 'R', spec: 'R' })
    const readMail = (messageIds: string[] = []) =>
      readBotRunWorkerMail(db, { sessionId: SESSION_ID, since, messageIds })
    if (!isOrcaSessionId(SESSION_ID) || !isOrcaSessionId(WORKER_ID)) {
      throw new Error('bad id')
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
    expect(readMail().hasUnreportedOpenDispatch).toBe(true)
    const to = `run:${run.id}`
    db.insertMessage({
      id: 'm1',
      runId: run.id,
      from: `dispatch:${d.id}`,
      to,
      subject: '1',
      body: '1',
      type: 'worker_done'
    })
    db.insertMessage({
      id: 'm2',
      runId: run.id,
      from: 'orca:worker-stop',
      to,
      subject: '2',
      body: '2',
      type: 'escalation',
      payload: JSON.stringify({ dispatchId: d.id })
    })
    const m = readMail(['m1', 'm2'])
    expect([
      m.hasDispatches,
      m.hasUnreadMail,
      m.hasUnreportedOpenDispatch,
      m.matchedMessageIds.sort()
    ]).toEqual([true, true, false, ['m1', 'm2']])
    db.db.prepare('UPDATE messages SET read = 1').run()
    expect(readMail().hasUnreportedOpenDispatch).toBe(false)
    db.close()
  })
})
