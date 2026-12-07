import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { OrchestrationDb } from './orchestration-db'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { parseKnowledgeMemoryFlush } from '../../../../shared/knowledge/knowledge-memory-flush'

it('persists a narrower host flush across child workers, retries and restart without creating an audience', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-flush-dispatch-'))
  const path = join(directory, 'state.sqlite')
  let db = new OrchestrationDb(path)
  const flush = { flushId: '123e4567-e89b-42d3-a456-426614174099' }
  try {
    const run = db.createRun({
      objective: 'Remote-like helper work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: testOrcaSessionId('host-root-session')
    })
    const rootTask = db.createTask({ runId: run.id, spec: 'Parent before its host flush' })
    const root = db.createDispatchContext({
      taskId: rootTask.id,
      assigneeHandle: 'term_parent',
      creator: { kind: 'session', orcaSessionId: testOrcaSessionId('host-root-session') },
      maxDepth: 4
    })
    expect(root.knowledge_memory_flush).toBeNull()
    const childTask = db.createTask({ runId: run.id, spec: 'Child created during host flush' })
    const child = db.createDispatchContext({
      taskId: childTask.id,
      assigneeHandle: 'term_child',
      creator: { kind: 'terminal', handle: 'term_parent', knowledgeMemoryFlush: flush },
      maxDepth: 4
    })
    const next = db.createStartingWorkerDispatch({
      taskRunId: run.id,
      taskSpec: 'Nested inherited flush',
      creator: { kind: 'terminal', handle: 'term_child' },
      maxDepth: 4,
      startOptions: {}
    })
    expect(parseKnowledgeMemoryFlush(child.knowledge_memory_flush)).toEqual(flush)
    expect(parseKnowledgeMemoryFlush(next.dispatch.knowledge_memory_flush)).toEqual(flush)
    expect(next.dispatch.knowledge_audience).toBeNull()
    db.failWorkerStart(next.dispatch.id, 'seeded_failure', 'Fixture interruption')
    const retry = db.createStartingWorkerDispatch({
      taskId: next.task.id,
      retryOf: next.dispatch.id,
      creator: { kind: 'session', orcaSessionId: testOrcaSessionId('host-root-session') },
      maxDepth: 4,
      startOptions: {}
    })
    expect(parseKnowledgeMemoryFlush(retry.dispatch.knowledge_memory_flush)).toEqual(flush)
    db.close()
    db = new OrchestrationDb(path)
    expect(
      parseKnowledgeMemoryFlush(
        db.getDispatchContextById(retry.dispatch.id)?.knowledge_memory_flush
      )
    ).toEqual(flush)
    expect(db.getDispatchContextById(retry.dispatch.id)?.knowledge_audience).toBeNull()
    db.db.exec(
      'ALTER TABLE dispatch_contexts DROP COLUMN knowledge_memory_flush; PRAGMA user_version=58'
    )
    db.close()
    db = new OrchestrationDb(path)
    expect(db.getDispatchContextById(root.id)?.knowledge_memory_flush).toBeNull()
    expect(db.getTask(childTask.id)?.spec).toBe('Child created during host flush')
    expect(db.db.pragma('user_version', { simple: true })).toBe(59)
  } finally {
    db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
