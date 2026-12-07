import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { parseKnowledgeFederatedOrigin } from '../../../../shared/knowledge/knowledge-federated-origin'
import { knowledgeDelegationSchema } from '../../../../shared/knowledge/knowledge-delegation'
import { knowledgeFederatedDescendantContext } from '../../../knowledge/knowledge-federated-descendant-context'
import { OrchestrationDb } from './orchestration-db'

const homeDelegation = knowledgeDelegationSchema.parse({
  format: 'knowledge-delegation-v1',
  rootSessionId: 'home-root-session',
  rootTurnKey: 'home-turn',
  writesEnabled: false,
  audience: { kind: 'owner-private', botId: 'garden-bot', sessionId: 'home-root-session' }
})

function fixture(db: OrchestrationDb) {
  db.createRemoteDispatchAttachment({
    dispatchId: 'ctx_origin_root',
    runId: 'run_origin_home',
    taskId: 'task_origin_root',
    homePeerFingerprint: 'home-credential',
    protocolVersion: 3,
    runtimeEpoch: 'server-epoch',
    knowledgeAudience: homeDelegation,
    mutationReceipt: {
      callerFingerprint: 'home-credential',
      requestId: 'origin-attach',
      method: 'orchestration.federationAttachStart',
      payloadHash: 'fixture'
    }
  })
  db.prepareRemoteAttachmentAuthority({
    dispatchId: 'ctx_origin_root',
    paneKey: 'pane_origin_root',
    processIncarnation: 'process-origin',
    worktreeId: 'folder:seeded',
    terminalHandle: 'term_origin_root',
    setupState: 'not_applicable',
    effects: []
  })
  db.recordRemoteAttachmentStage({
    dispatchId: 'ctx_origin_root',
    state: 'ready',
    stage: 'input_accepted'
  })
  const run = db.createRun({
    objective: 'Local helper work',
    coordinatorHandle: 'term_origin_root',
    coordinatorPaneKey: 'pane_origin_root'
  })
  const task = db.createTask({ runId: run.id, spec: 'First helper' })
  const first = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_origin_child',
    assigneePaneKey: 'pane_origin_child',
    processIncarnation: 'child-process',
    creator: {
      kind: 'terminal',
      handle: 'term_origin_root',
      paneKey: 'pane_origin_root',
      processIncarnation: 'process-origin',
      knowledgeAudience: knowledgeDelegationSchema.parse({
        format: 'knowledge-delegation-v1',
        rootSessionId: 'forged-root',
        rootTurnKey: 'forged-turn',
        writesEnabled: true,
        audience: { kind: 'owner-private', botId: 'forged-bot', sessionId: 'forged-root' }
      })
    },
    maxDepth: 4
  })
  return { run, first }
}
const expected = {
  format: 'knowledge-federated-origin-v1',
  homeDispatchId: 'ctx_origin_root',
  homeRunId: 'run_origin_home',
  homePeerFingerprint: 'home-credential',
  runtimeEpoch: 'server-epoch',
  attachmentGeneration: 1,
  delegation: homeDelegation
}

it('persists a host-captured federated origin across nested helpers and restart, never accepting supplied private audience', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-origin-'))
  const path = join(directory, 'state.sqlite')
  let db = new OrchestrationDb(path)
  try {
    const { run, first } = fixture(db)
    expect(parseKnowledgeFederatedOrigin(first.knowledge_federated_origin)).toEqual(expected)
    expect(first.knowledge_audience).toBeNull()
    const secondTask = db.createTask({ runId: run.id, spec: 'Nested helper' })
    const second = db.createDispatchContext({
      taskId: secondTask.id,
      assigneeHandle: 'term_origin_grandchild',
      assigneePaneKey: 'pane_origin_grandchild',
      processIncarnation: 'grandchild-process',
      creator: {
        kind: 'terminal',
        handle: 'term_origin_child',
        paneKey: 'pane_origin_child',
        processIncarnation: 'child-process'
      },
      maxDepth: 4
    })
    expect(parseKnowledgeFederatedOrigin(second.knowledge_federated_origin)).toEqual(expected)
    db.close()
    db = new OrchestrationDb(path)
    const captured = knowledgeFederatedDescendantContext(
      { getOrchestrationDb: () => db, getRuntimeId: () => 'server-epoch' },
      'term_origin_grandchild',
      'pane_origin_grandchild',
      () => {}
    )
    expect(captured?.rootDispatchId).toBe('ctx_origin_root')
    expect(captured?.origin).toEqual(expected)
    db.recordRemoteAttachmentStage({
      dispatchId: 'ctx_origin_root',
      state: 'succeeded',
      stage: 'settled'
    })
    expect(() => captured?.assertCurrent()).not.toThrow()
    db.recordRemoteAttachmentStage({
      dispatchId: 'ctx_origin_root',
      state: 'failed',
      stage: 'settled'
    })
    expect(() => captured?.assertCurrent()).not.toThrow()
    db.db
      .prepare(
        'UPDATE remote_dispatch_attachments SET consumer_generation = consumer_generation + 1 WHERE dispatch_id = ?'
      )
      .run('ctx_origin_root')
    expect(() => captured?.assertCurrent()).toThrow('revoked')
  } finally {
    db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('does not derive missing legacy authority during schema migration or promote it through a fresh parent on reuse', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-origin-migrate-'))
  const path = join(directory, 'state.sqlite')
  let db = new OrchestrationDb(path)
  try {
    const { run, first } = fixture(db)
    db.db.exec(
      'ALTER TABLE dispatch_contexts DROP COLUMN knowledge_federated_origin; PRAGMA user_version=57'
    )
    db.close()
    db = new OrchestrationDb(path)
    expect(db.getDispatchContextById(first.id)?.knowledge_federated_origin).toBeNull()
    expect(db.getTask(first.task_id)?.spec).toBe('First helper')
    expect(
      knowledgeFederatedDescendantContext(
        { getOrchestrationDb: () => db, getRuntimeId: () => 'server-epoch' },
        'term_origin_child',
        'pane_origin_child',
        () => {}
      )
    ).toBeNull()
    const follow = db.createStartingWorkerDispatch({
      taskRunId: run.id,
      taskSpec: 'Continue legacy helper',
      followUpOf: first.id,
      creator: {
        kind: 'terminal',
        handle: 'term_origin_root',
        paneKey: 'pane_origin_root',
        processIncarnation: 'process-origin'
      },
      maxDepth: 4,
      startOptions: {}
    })
    expect(follow.dispatch.knowledge_federated_origin).toBeNull()
  } finally {
    db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('keeps a federated helper read-only on owner reuse and rejects a different bot without leaving a new task', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const { run, first } = fixture(db)
    const root = testOrcaSessionId('origin-owner-reuse')
    db.recordBotConversationActsFor(root, { actsFor: [{ kind: 'owner' }] })
    const owner = knowledgeDelegationSchema.parse({
      ...homeDelegation,
      rootSessionId: root,
      rootTurnKey: 'new-owner-turn',
      writesEnabled: true,
      audience: { kind: 'owner-private', botId: 'garden-bot', sessionId: root }
    })
    const follow = db.createStartingWorkerDispatch({
      taskRunId: run.id,
      taskSpec: 'Continue with owner',
      followUpOf: first.id,
      creator: { kind: 'session', orcaSessionId: root, knowledgeAudience: owner },
      maxDepth: 4,
      startOptions: {}
    })
    expect(parseKnowledgeFederatedOrigin(follow.dispatch.knowledge_federated_origin)).toEqual(
      expected
    )
    expect(follow.dispatch.knowledge_audience).toBeNull()
    const otherTask = db.createTask({ runId: run.id, spec: 'Another helper' })
    const other = db.createDispatchContext({
      taskId: otherTask.id,
      assigneeHandle: 'term_other_child',
      assigneePaneKey: 'pane_other_child',
      processIncarnation: 'other-child-process',
      creator: {
        kind: 'terminal',
        handle: 'term_origin_root',
        paneKey: 'pane_origin_root',
        processIncarnation: 'process-origin'
      },
      maxDepth: 4
    })
    expect(() =>
      db.createStartingWorkerDispatch({
        taskRunId: run.id,
        taskSpec: 'Must not leak to another bot',
        followUpOf: other.id,
        creator: {
          kind: 'session',
          orcaSessionId: root,
          knowledgeAudience: { ...owner, audience: { ...owner.audience, botId: 'other-bot' } }
        },
        maxDepth: 4,
        startOptions: {}
      })
    ).toThrow('scope changed')
    expect(
      db.db.prepare('SELECT id FROM tasks WHERE spec = ?').all('Must not leak to another bot')
    ).toEqual([])
  } finally {
    db.close()
  }
})
