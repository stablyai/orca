import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { OrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'

// botChatWorking gates both the answered-handoff end and the unanswered settlement: a chat's
// active worker holds them, whichever id of its /clear lineage the turn ran as.

const ROOT = testOrcaSessionId('5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d')
const SUCCESSOR = testOrcaSessionId('6b7c8d9e-0f1a-4b2c-9d3e-4f5a6b7c8d9e')
vi.mock('../../../../orchestration/addressing/session-lineage/canonical-orca-session-id', () => ({
  canonicalOrcaSessionId: (id: OrcaSessionId) => (id === SUCCESSOR ? ROOT : id)
}))

const { OrchestrationDb } = await import('../../../../orchestration/db/orchestration-db')
const { ACTIVE_DISPATCH_SQL, botChatWorking } = await import('./bot-handoff-end')

let db: InstanceType<typeof OrchestrationDb>
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
})

function workerBy(creator: OrcaSessionId): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'Scan' })
  return db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: creator },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  }).dispatch.id
}
const finish = (id: string) =>
  db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(id)

it('a turn after /clear sees the worker its chat started, stored under the /clear root', () => {
  const worker = workerBy(ROOT)
  expect(botChatWorking(db, SUCCESSOR)).toBe(true)
  expect(botChatWorking(db, ROOT)).toBe(true)
  finish(worker)
  expect(botChatWorking(db, SUCCESSOR)).toBe(false)
})

it('a worker still running behind many newer finished ones holds the chat working', () => {
  workerBy(ROOT)
  for (let i = 0; i < 60; i++) {
    finish(workerBy(ROOT))
  }
  expect(botChatWorking(db, ROOT)).toBe(true)
})

it("another chat's worker and a non-Orca session id read as not working", () => {
  workerBy(testOrcaSessionId('7c8d9e0f-1a2b-4c3d-8e4f-5a6b7c8d9e0f'))
  expect(botChatWorking(db, ROOT)).toBe(false)
  expect(botChatWorking(db, 'chat')).toBe(false)
})

it("seeks the chat's own running dispatches, never other chats' or its finished ones", () => {
  const plan = db.db
    .prepare(`EXPLAIN QUERY PLAN ${ACTIVE_DISPATCH_SQL}`)
    .all(SUCCESSOR, ROOT)
    .map((row) => String(row.detail))
  expect(plan).toEqual([
    'SEARCH dispatch_contexts USING INDEX idx_dispatch_active_creator_orca_session (creator_orca_session_id=?)'
  ])
})
