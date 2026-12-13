import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { formatOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { OrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'

// A handoff's work ended (bot_request_outcomes.ended_at): the sender's Other chats row stops
// counting workers its target starts after that, and the cutoff never moves a counted worker.

const hostRef: { current: unknown } = { current: null }
vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => hostRef.current,
  onStructuredAgentSessionHostChanged: () => () => {}
}))

const { OrchestrationDb } = await import('../db/orchestration-db')
const { readWorkerDock } = await import('./worker-dock-read')
const { workerDockRelationWorkersSql } = await import('./worker-dock-delegations')
const { WORKER_DOCK_ELSEWHERE_CANDIDATES_SQL, workerDockElsewhereSignature } =
  await import('./worker-dock-elsewhere')

const A = testOrcaSessionId('1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d')
const B = testOrcaSessionId('3c4d5e6f-7a8b-4c9d-aebf-2a3b4c5d6e7f')
const C = testOrcaSessionId('4d5e6f7a-8b9c-4dae-bfca-3b4c5d6e7f8a')
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const address = formatOrcaSessionAddress

let db: InstanceType<typeof OrchestrationDb>
beforeEach(() => {
  vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
  db = new OrchestrationDb(':memory:')
  const records = new Map<string, ReturnType<typeof agentSessionRecordFixture>>(
    [A, B, C].map((sessionId) => [
      sessionId,
      agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    ])
  )
  hostRef.current = {
    deps: {
      store: {
        getConversation: (sessionId: string) => {
          const found = records.get(sessionId)
          return found ? agentSessionConversationView(found) : null
        },
        listConversations: () => [...records.values()].map(agentSessionConversationView),
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] })
      }
    },
    hasSession: (sessionId: string) => records.has(sessionId)
  }
})
afterEach(() => {
  db.close()
  hostRef.current = null
  vi.useRealTimers()
})

/** Whole seconds, as SQLite's datetime('now') stamps them. */
const at = (ago: number) => Math.floor((Date.now() - ago) / 1000)

function startWorker(creator: OrcaSessionId): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'Scan' })
  return db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: creator },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  }).dispatch.id
}
function workerBy(creator: OrcaSessionId, createdAgo: number): string {
  const id = startWorker(creator)
  db.db
    .prepare(
      "UPDATE worker_dispatches SET created_at = datetime(?, 'unixepoch') WHERE dispatch_id = ?"
    )
    .run(at(createdAgo), id)
  return id
}
/** A worker created a second after the handoff's stored end: SQLite's real clock stamped that end,
 *  not the frozen Date, so a slow setup can't move the worker before it. */
function workerAfterEnd(creator: OrcaSessionId, messageId: string): string {
  const id = startWorker(creator)
  db.db
    .prepare(
      `UPDATE worker_dispatches SET created_at = (
         SELECT datetime(ended_at, '+1 second') FROM bot_request_outcomes WHERE message_id = ?
       ) WHERE dispatch_id = ?`
    )
    .run(messageId, id)
  return id
}
const succeed = (id: string) =>
  db.db.prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?").run(id)
/** A's handoff to `to`, mailed `ago` before now; its id. */
function handoff(to: OrcaSessionId, ago: number): string {
  const id = db.insertMessage({
    from: address(A),
    to: address(to),
    subject: 'Run the scan',
    type: 'handoff'
  }).id
  db.db
    .prepare('UPDATE worker_dock_delegations SET last_at = ? WHERE message_id = ?')
    .run(Date.now() - ago, id)
  return id
}
/** The handoff's work ended `ago` before now, as the closing turn end stamps it. */
function ended(messageId: string, ago: number): void {
  db.recordBotHandoffEnded(messageId)
  db.db
    .prepare(
      "UPDATE bot_request_outcomes SET ended_at = datetime(?, 'unixepoch') WHERE message_id = ?"
    )
    .run(at(ago), messageId)
}
const rows = () =>
  (
    readWorkerDock(db, { party: address(A), direction: 'around', currentOnly: true }).elsewhere ??
    []
  ).map((row) => [row.source, row.running])
const signature = () => workerDockElsewhereSignature(db, A)
const endedAt = (id: string) => db.getBotRequestOutcomeEnd(id)?.endedAt

it('stops counting unrelated workers once the answered handoff ended, while the target still shows them', () => {
  const h = handoff(B, 4 * HOUR)
  const fix = workerBy(B, 3 * HOUR)
  db.recordBotAnswer(h)
  ended(h, 2 * HOUR)
  workerBy(B, HOUR)
  workerBy(B, 0)
  expect(rows()).toEqual([[B, 1]])
  succeed(fix)
  expect(rows()).toEqual([])
  expect(
    readWorkerDock(db, { party: address(B), direction: 'around', currentOnly: true }).rows
  ).toHaveLength(2)
})

it('keeps the day-long window for a handoff with no end, and a newer handoff opens it again', () => {
  const h = handoff(B, 3 * HOUR)
  workerBy(B, HOUR)
  expect(rows()).toEqual([[B, 1]])
  db.recordBotAnswer(h)
  ended(h, 30 * 60_000)
  workerBy(B, 0)
  expect(rows()).toEqual([[B, 1]])
  // The relation now names the newer handoff, which has no end.
  handoff(B, 0)
  expect(rows()).toEqual([[B, 2]])
})

it('counts a worker created in the same second the handoff ended, not one a second later', () => {
  const h = handoff(B, HOUR)
  db.recordBotAnswer(h)
  ended(h, 10 * 60_000)
  workerBy(B, 10 * 60_000)
  expect(rows()).toEqual([[B, 1]])
  workerBy(B, 10 * 60_000 - 1_000)
  expect(rows()).toEqual([[B, 1]])
})

it('an accepting reply alone ends nothing; the end leaves the counted worker and the signature as they were', () => {
  const h = handoff(B, HOUR)
  expect(db.recordBotAnswer(h)).toEqual({ posted: false })
  const delegated = workerBy(B, HOUR - 1_000)
  expect(endedAt(h)).toBeNull()
  expect(rows()).toEqual([[B, 1]])
  const before = signature()
  // The result reply leaves the outcome answered.
  expect(db.recordBotAnswer(h)).toBeNull()
  expect(signature()).toBe(before)
  db.recordBotHandoffEnded(h)
  expect(signature()).toBe(before)
  expect(endedAt(h)).toEqual(expect.any(String))
  succeed(delegated)
  workerAfterEnd(B, h)
  expect(rows()).toEqual([])
})

it('never ends an unanswered handoff, so later work keeps counting', () => {
  const h = handoff(B, HOUR)
  db.recordBotRequestOutcome(h, 'unanswered')
  db.recordBotHandoffEnded(h)
  expect(endedAt(h)).toBeNull()
  workerBy(B, 0)
  expect(rows()).toEqual([[B, 1]])
})

it('an answer after an unanswered outcome keeps its first time and moves no cutoff', () => {
  const h = handoff(B, 3 * HOUR)
  db.recordBotRequestOutcome(h, 'unanswered')
  const recordedAt = () =>
    db.db.prepare('SELECT recorded_at FROM bot_request_outcomes WHERE message_id = ?').get(h)
  const first = recordedAt()
  workerBy(B, 2 * HOUR)
  const before = signature()
  expect(db.recordBotAnswer(h)).toEqual({ posted: false })
  expect(recordedAt()).toEqual(first)
  expect(signature()).toBe(before)
  db.recordBotHandoffEnded(h)
  expect(signature()).toBe(before)
  expect(rows()).toEqual([[B, 1]])
  workerAfterEnd(B, h)
  expect(rows()).toEqual([[B, 1]])
})

it('prunes a month-old relation whose only running worker started after its handoff ended', () => {
  const done = handoff(B, 0)
  handoff(C, 0)
  db.recordBotAnswer(done)
  ended(done, 31 * DAY)
  db.db.prepare('UPDATE worker_dock_delegations SET last_at = ?').run(Date.now() - 31 * DAY - HOUR)
  workerBy(B, 31 * DAY - 60_000)
  workerBy(C, 31 * DAY - 60_000)
  // The hourly prune runs on the next handoff from A.
  vi.setSystemTime(Date.now() + 2 * HOUR)
  handoff(testOrcaSessionId('6f7a8b9c-adbe-4fca-9b0c-5d6e7f8a9b0c'), 0)
  const targets = db.db
    .prepare('SELECT target FROM worker_dock_delegations')
    .all()
    .map((row) => row.target)
  expect(targets).toContain(C)
  expect(targets).not.toContain(B)
})

it('reads each relation end by key, before any worker, in every place that counts them', () => {
  const plan = (sql: string, ...args: (string | number)[]) =>
    db.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...args)
      .map((row) => String(row.detail))
  const PK = 'USING INDEX sqlite_autoindex_bot_request_outcomes_1 (message_id=?)'
  const hot = plan(WORKER_DOCK_ELSEWHERE_CANDIDATES_SQL, A)
  const outcome = hot.findIndex((step) => step.includes(PK))
  expect(outcome).toBeGreaterThan(-1)
  expect(outcome).toBeLessThan(
    hot.findIndex((step) => step.includes('worker_dock_source_state_time'))
  )
  const prune = plan(
    `DELETE FROM worker_dock_delegations WHERE source = ? AND last_at < ?
     AND NOT EXISTS (${workerDockRelationWorkersSql('worker_dock_delegations')})`,
    A,
    0
  )
  const wake = plan(
    `SELECT DISTINCT d.source FROM json_each(?) pairs
     JOIN worker_dock_delegations d
       ON d.source = json_extract(pairs.value, '$[0]') AND d.target = json_extract(pairs.value, '$[1]')
     WHERE d.last_at > ? OR EXISTS (${workerDockRelationWorkersSql('d')})`,
    '[]',
    0
  )
  for (const steps of [prune, wake]) {
    expect(steps.some((step) => step.startsWith('SEARCH o ') && step.includes(PK))).toBe(true)
  }
  // No table scan: only the wake's bounded list of written pairs.
  expect([...hot, ...prune, ...wake].filter((step) => step.startsWith('SCAN'))).toEqual([
    'SCAN pairs VIRTUAL TABLE INDEX 1:'
  ])
})
