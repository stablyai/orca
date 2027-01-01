import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import type { AgentSessionRecordReader } from '../addressing/session-lineage/structured-session-lineage'
import { OrchestrationDb } from '../db/orchestration-db'
import { orchestrationProjectionFacts } from './orchestration-projection-facts'
import { restoredSessionContexts } from './visible-session-dispatch-lineage'

const CHILD_PANE = 'tab_child:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const PARENT_PANE = 'tab_parent:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

let db: OrchestrationDb

afterEach(() => db.close())

function restoredContext(kind?: 'worker' | 'reviewer') {
  db = new OrchestrationDb(':memory:')
  const sessionId = testOrcaSessionId('00000001')
  const run = db.runs.createRun({
    objective: 'restored run',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({
    runId: run.id,
    spec: 'Review the redirect fix',
    taskTitle: 'Review the redirect fix',
    ...(kind ? { kind } : {})
  })
  const dispatch = db.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: formatOrcaSessionAddress(sessionId),
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatch.id)
  const records = {
    getRecord: () => null,
    listRecords: () => [],
    listVisibleSessionIds: () => [sessionId],
    listClearedFrom: () => [],
    senderIdentityRevision: () => 1,
    lineageRevision: () => ({ revision: 1 })
  } satisfies AgentSessionRecordReader
  const facts = orchestrationProjectionFacts(db)
  return restoredSessionContexts(
    facts!,
    [1],
    records,
    () => CHILD_PANE,
    () => PARENT_PANE
  )?.[CHILD_PANE]
}

describe('restored session dispatch lineage', () => {
  it('carries the Task title and reviewer kind onto the restored context', () => {
    expect(restoredContext('reviewer')).toMatchObject({
      taskId: expect.any(String),
      dispatchId: expect.any(String),
      taskTitle: 'Review the redirect fix',
      kind: 'reviewer'
    })
  })

  it('leaves kind absent for a Task with no recorded role', () => {
    const context = restoredContext()
    expect(context).toMatchObject({ taskTitle: 'Review the redirect fix' })
    expect(context).not.toHaveProperty('kind')
  })
})
