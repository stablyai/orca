import { expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { knowledgeAuthorityWatch } from './knowledge-authority-watch'
import { KnowledgeRemoteCalls } from './knowledge-remote-calls'
import { remoteKnowledgeBytes, remoteKnowledgeChunk } from './knowledge-remote-transfer'
import { advanceRuntimeEnvironmentTransportGeneration } from '../ipc/runtime-environments/connections/runtime-environment-transport-generation'

it('discards a partially buffered transfer on a real dispatch fence write, but not ordinary progress', async () => {
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'Scoped transfer',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.createTask({ runId: run.id, spec: 'Read one scoped record' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_watch',
    creator: { kind: 'system' },
    maxDepth: 4
  })
  const context = {
    dispatchId: dispatch.id,
    rootDispatchId: dispatch.id,
    conversationId: 'peerconv_watch',
    peerRunId: 'run_remote',
    peerFingerprint: 'paired-fixture',
    assertCurrent: () => {
      if (
        db.getDispatchContextById(dispatch.id)?.consumer_generation !== dispatch.consumer_generation
      ) {
        throw new Error('Captured dispatch replaced')
      }
    }
  }
  const broker = new KnowledgeRemoteCalls(
    () => {},
    (authority, revoke) =>
      knowledgeAuthorityWatch({ getOrchestrationDb: () => db }, authority, {
        dispatches: [dispatch.id]
      })(revoke)
  )
  try {
    const normal = broker.submit({ operation: 'binding' }, context)
    const first = broker.list('paired-fixture')[0]!
    db.db
      .prepare('UPDATE dispatch_contexts SET last_failure=? WHERE id=?')
      .run('Progress only', dispatch.id)
    await Promise.resolve()
    const reply = remoteKnowledgeBytes({ ok: true, value: 'Visible record' })
    broker.respond('paired-fixture', first.callId, remoteKnowledgeChunk(reply, 0))
    expect(await normal).toBe('Visible record')

    const pending = broker.submit({ operation: 'binding' }, context)
    const rejected = expect(pending).rejects.toThrow('interrupted')
    const call = broker.list('paired-fixture')[0]!
    const bytes = remoteKnowledgeBytes({ ok: true, value: 'PRIVATE_WATCH_SENTINEL'.repeat(10000) })
    const accepted = broker.respond('paired-fixture', call.callId, remoteKnowledgeChunk(bytes, 0))
    expect(accepted.complete).toBe(false)
    db.db
      .prepare('UPDATE dispatch_contexts SET consumer_generation=consumer_generation+1 WHERE id=?')
      .run(dispatch.id)
    await rejected
    expect(broker.list('paired-fixture')).toEqual([])
    expect(() => broker.read('paired-fixture', call.callId, 0)).toThrow('not found')
    expect(() =>
      broker.respond('paired-fixture', call.callId, remoteKnowledgeChunk(bytes, accepted.offset))
    ).toThrow('not found')
  } finally {
    broker.dispose()
    db.close()
  }
})

it('retires only the pinned pairing generation and cannot leave a cancelled call registered', async () => {
  const db = new OrchestrationDb(':memory:')
  const context = {
    dispatchId: 'ctx_pairing',
    rootDispatchId: 'ctx_pairing',
    conversationId: 'peerconv_pairing',
    peerRunId: 'run_remote',
    peerFingerprint: 'paired-fixture',
    assertCurrent: () => {}
  }
  const broker = new KnowledgeRemoteCalls(
    () => {},
    (authority, revoke) =>
      knowledgeAuthorityWatch({ getOrchestrationDb: () => db }, authority, {
        remote: true,
        environmentId: 'watch-pairing'
      })(revoke)
  )
  try {
    const pending = broker.submit({ operation: 'binding' }, context)
    const rejected = expect(pending).rejects.toThrow('interrupted')
    advanceRuntimeEnvironmentTransportGeneration('other-watch-pairing')
    expect(broker.list('paired-fixture')).toHaveLength(1)
    advanceRuntimeEnvironmentTransportGeneration('watch-pairing')
    await rejected
    expect(broker.list('paired-fixture')).toEqual([])
  } finally {
    broker.dispose()
    db.close()
  }
})
