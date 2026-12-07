import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { isOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import {
  knowledgeDelegationSchema,
  parseKnowledgeDelegation
} from '../../../../shared/knowledge/knowledge-delegation'
import { OrchestrationDb } from './orchestration-db'

const ROOT = '123e4567-e89b-42d3-a456-426614174000'
if (!isOrcaSessionId(ROOT)) {
  throw new Error('Fixture needs a host session ID')
}
const owner = knowledgeDelegationSchema.parse({
  format: 'knowledge-delegation-v1',
  rootSessionId: ROOT,
  rootTurnKey: 'host-turn-1',
  writesEnabled: true,
  audience: { kind: 'owner-private', botId: 'garden-bot', sessionId: ROOT }
})

it('persists the captured audience through nested workers and restart instead of accepting a new child scope', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-dispatch-'))
  let db = new OrchestrationDb(join(directory, 'state.sqlite'))
  try {
    const run = db.createRun({
      objective: 'Seeded work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: ROOT
    })
    db.recordBotConversationActsFor(ROOT, { actsFor: [{ kind: 'owner' }] })
    const task = db.createTask({ runId: run.id, spec: 'Primary task' })
    const primary = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_primary',
      assigneePaneKey: 'pane_primary',
      processIncarnation: 'process-primary',
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: owner },
      maxDepth: 4
    })
    const childTask = db.createTask({ runId: run.id, spec: 'Child task' })
    const child = db.createDispatchContext({
      taskId: childTask.id,
      assigneeHandle: 'term_child',
      assigneePaneKey: 'pane_child',
      processIncarnation: 'process-child',
      creator: {
        kind: 'terminal',
        handle: 'term_primary',
        knowledgeAudience: {
          ...owner,
          rootTurnKey: 'forged-later-turn',
          audience: { ...owner.audience, botId: 'other-bot' }
        }
      },
      maxDepth: 4
    })
    const grandchild = db.createStartingWorkerDispatch({
      taskRunId: run.id,
      taskSpec: 'Grandchild task',
      creator: { kind: 'terminal', handle: 'term_child' },
      maxDepth: 4,
      startOptions: {}
    })
    expect(parseKnowledgeDelegation(primary.knowledge_audience)).toEqual(owner)
    expect(parseKnowledgeDelegation(child.knowledge_audience)).toEqual(owner)
    expect(parseKnowledgeDelegation(grandchild.dispatch.knowledge_audience)).toEqual(owner)
    expect(grandchild.dispatch.creator_dispatch_id).toBe(child.id)
    db.close()
    db = new OrchestrationDb(join(directory, 'state.sqlite'))
    expect(
      parseKnowledgeDelegation(
        db.getDispatchContextById(grandchild.dispatch.id)?.knowledge_audience
      )
    ).toEqual(owner)
    expect(db.getTask(grandchild.task.id)?.spec).toBe('Grandchild task')
  } finally {
    db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps conversation and read-only authority on retry and rejects reuse under an incompatible audience', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'Seeded conversation',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: ROOT
    })
    db.recordBotConversationActsFor(ROOT, { actsFor: [{ kind: 'owner' }] })
    const conversation = knowledgeDelegationSchema.parse({
      ...owner,
      writesEnabled: false,
      audience: { kind: 'conversation', botId: 'garden-bot', sessionId: ROOT, sessionKey: ROOT }
    })
    const initial = db.createStartingWorkerDispatch({
      taskRunId: run.id,
      taskSpec: 'Read-only conversation task',
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: conversation },
      maxDepth: 4,
      startOptions: {}
    })
    db.failWorkerStart(initial.dispatch.id, 'seeded_failure', 'Fixture interruption')
    const retry = db.createStartingWorkerDispatch({
      taskId: initial.task.id,
      retryOf: initial.dispatch.id,
      creator: {
        kind: 'session',
        orcaSessionId: ROOT,
        knowledgeAudience: { ...owner, rootTurnKey: 'later-owner-turn' }
      },
      maxDepth: 4,
      startOptions: {}
    })
    expect(parseKnowledgeDelegation(retry.dispatch.knowledge_audience)).toEqual(conversation)
    const different = knowledgeDelegationSchema.parse({
      ...owner,
      audience: {
        kind: 'conversation',
        botId: 'garden-bot',
        sessionId: '123e4567-e89b-42d3-a456-426614174001',
        sessionKey: 'another-conversation'
      }
    })
    expect(() =>
      db.createStartingWorkerDispatch({
        taskRunId: run.id,
        taskSpec: 'Must not reuse this context',
        followUpOf: retry.dispatch.id,
        creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: different },
        maxDepth: 4,
        startOptions: {}
      })
    ).toThrow('scope changed')
    expect(
      db.db
        .prepare('SELECT id FROM dispatch_contexts WHERE follow_up_of_dispatch_id=?')
        .all(retry.dispatch.id)
    ).toEqual([])
    expect(
      db.db.prepare('SELECT id FROM tasks WHERE spec=?').all('Must not reuse this context')
    ).toEqual([])
    const privateWorker = db.createStartingWorkerDispatch({
      taskRunId: run.id,
      taskSpec: 'Private worker context',
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: owner },
      maxDepth: 4,
      startOptions: {}
    })
    db.failWorkerStart(privateWorker.dispatch.id, 'seeded_failure', 'Fixture interruption')
    expect(() =>
      db.createStartingWorkerDispatch({
        taskId: privateWorker.task.id,
        retryOf: privateWorker.dispatch.id,
        creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: conversation },
        maxDepth: 4,
        startOptions: {}
      })
    ).toThrow('scope changed')
    expect(
      db.db
        .prepare('SELECT id FROM dispatch_contexts WHERE retry_of_dispatch_id=?')
        .all(privateWorker.dispatch.id)
    ).toEqual([])
    const normal = db.createStartingWorkerDispatch({
      taskRunId: run.id,
      taskSpec: 'Worker later reused by host flush',
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: owner },
      maxDepth: 4,
      startOptions: {}
    })
    db.failWorkerStart(normal.dispatch.id, 'seeded_failure', 'Fixture interruption')
    const memoryFlush = { flushId: '123e4567-e89b-42d3-a456-426614174099' }
    const flush = db.createStartingWorkerDispatch({
      taskId: normal.task.id,
      retryOf: normal.dispatch.id,
      creator: {
        kind: 'session',
        orcaSessionId: ROOT,
        knowledgeAudience: { ...owner, memoryFlush }
      },
      maxDepth: 4,
      startOptions: {}
    })
    expect(parseKnowledgeDelegation(flush.dispatch.knowledge_audience)).toEqual({
      ...owner,
      memoryFlush
    })
    db.failWorkerStart(flush.dispatch.id, 'seeded_failure', 'Fixture interruption')
    const retained = db.createStartingWorkerDispatch({
      taskId: normal.task.id,
      retryOf: flush.dispatch.id,
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: owner },
      maxDepth: 4,
      startOptions: {}
    })
    expect(parseKnowledgeDelegation(retained.dispatch.knowledge_audience)).toEqual({
      ...owner,
      memoryFlush
    })
  } finally {
    db.close()
  }
})

it('adds the snapshot column to legacy state without deriving private authority from old owner stamps', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-migration-'))
  const path = join(directory, 'state.sqlite')
  let db = new OrchestrationDb(path)
  try {
    const run = db.createRun({
      objective: 'Legacy work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: ROOT
    })
    db.recordBotConversationActsFor(ROOT, { actsFor: [{ kind: 'owner' }] })
    const task = db.createTask({ runId: run.id, spec: 'Legacy work must survive' })
    const worker = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_legacy',
      creator: { kind: 'session', orcaSessionId: ROOT },
      maxDepth: 4
    })
    db.db.exec(
      'ALTER TABLE dispatch_contexts DROP COLUMN knowledge_audience; PRAGMA user_version=55'
    )
    db.close()
    db = new OrchestrationDb(path)
    expect(db.getDispatchContextById(worker.id)?.acts_for).toBe('[{"kind":"owner"}]')
    expect(db.getDispatchContextById(worker.id)?.knowledge_audience).toBeNull()
    expect(db.getTask(task.id)?.spec).toBe('Legacy work must survive')
    expect(() => parseKnowledgeDelegation('{"kind":"owner-private"}')).toThrow('invalid')
  } finally {
    db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
