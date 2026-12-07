import { expect, it } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { knowledgeDelegationSchema } from '../../shared/knowledge/knowledge-delegation'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { captureFederatedKnowledgeAuthority } from './knowledge-federated-home-context'
import { knowledgeFederatedWorkerContext } from './knowledge-federated-worker-context'

const ROOT = testOrcaSessionId('federated-knowledge-owner')
const delegation = knowledgeDelegationSchema.parse({
  format: 'knowledge-delegation-v1',
  rootSessionId: ROOT,
  rootTurnKey: 'captured-turn',
  writesEnabled: false,
  audience: { kind: 'owner-private', botId: 'garden-bot', sessionId: ROOT }
})

it('selects a legacy attachment by proved pane and process, denying replaced processes, peer identity and stopped attachments', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    db.createRemoteDispatchAttachment({
      dispatchId: 'ctx_legacy',
      runId: 'run_home',
      taskId: 'task_legacy',
      homePeerFingerprint: 'home-credential',
      protocolVersion: 3,
      runtimeEpoch: 'server-epoch',
      knowledgeAudience: delegation,
      mutationReceipt: {
        callerFingerprint: 'home-credential',
        requestId: 'attach-key',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'fixture-hash'
      }
    })
    db.prepareRemoteAttachmentAuthority({
      dispatchId: 'ctx_legacy',
      paneKey: 'pane_legacy',
      processIncarnation: 'process-1',
      worktreeId: 'folder:fixture',
      terminalHandle: 'term_legacy',
      setupState: 'not_applicable',
      effects: []
    })
    db.recordRemoteAttachmentStage({
      dispatchId: 'ctx_legacy',
      state: 'ready',
      stage: 'input_accepted'
    })
    const runtime = { getOrchestrationDb: () => db, getRuntimeId: () => 'server-epoch' }
    expect(
      knowledgeFederatedWorkerContext(runtime, 'pane_legacy', 'replacement', () => {})
    ).toBeNull()
    const capture = knowledgeFederatedWorkerContext(runtime, 'pane_legacy', 'process-1', () => {})
    expect(capture?.route).toBe('federated')
    expect(capture?.rootDispatchId).toBe('ctx_legacy')
    expect(capture?.peerFingerprint).toBe('home-credential')
    db.db
      .prepare(
        'UPDATE remote_dispatch_attachments SET home_peer_fingerprint = ? WHERE dispatch_id = ?'
      )
      .run('other-home', 'ctx_legacy')
    expect(() => capture?.assertCurrent()).toThrow('revoked')
    db.db
      .prepare(
        'UPDATE remote_dispatch_attachments SET home_peer_fingerprint = ? WHERE dispatch_id = ?'
      )
      .run('home-credential', 'ctx_legacy')
    db.beginRemoteAttachmentStop('ctx_legacy')
    expect(() => capture?.assertCurrent()).toThrow('revoked')
  } finally {
    db.close()
  }
})

it('uses the home snapshot for legacy requests and fences a different server epoch, Run or consumer generation', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'Seeded work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: ROOT
    })
    db.recordBotConversationActsFor(ROOT, { actsFor: [{ kind: 'owner' }] })
    const started = db.createStartingWorkerDispatch({
      taskRunId: run.id,
      taskSpec: 'Legacy task',
      maxDepth: 4,
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: delegation },
      startOptions: {},
      federation: {
        environmentId: 'env_server',
        environmentName: 'Fixture server',
        peerFingerprint: 'server-fingerprint',
        protocolVersion: 3
      }
    })
    db.updateFederatedDispatchResources({
      dispatchId: started.dispatch.id,
      remoteRuntimeEpoch: 'server-epoch',
      worktreeId: 'folder:fixture',
      terminalHandle: 'term_legacy'
    })
    db.markWorkerDispatchReady(started.dispatch.id)
    const target = {
      dispatchId: started.dispatch.id,
      conversationId: started.dispatch.id,
      peerRunId: run.id,
      runtimeEpoch: 'server-epoch',
      origin: {
        format: 'knowledge-federated-origin-v1' as const,
        homeDispatchId: started.dispatch.id,
        homeRunId: run.id,
        homePeerFingerprint: 'home-credential',
        runtimeEpoch: 'server-epoch',
        attachmentGeneration: 1,
        delegation
      }
    }
    const server = {
      environment_id: 'env_server',
      peer_fingerprint: 'server-fingerprint',
      home_fingerprint: 'home-credential',
      pairing_revision: 1
    }
    const capture = captureFederatedKnowledgeAuthority(db, target, server)
    expect(capture.delegation).toEqual(delegation)
    expect(() =>
      captureFederatedKnowledgeAuthority(
        db,
        {
          ...target,
          origin: {
            ...target.origin,
            delegation: { ...delegation, rootSessionId: 'other-owner-session' }
          }
        },
        server
      )
    ).toThrow('audience')
    expect(() =>
      captureFederatedKnowledgeAuthority(db, { ...target, peerRunId: 'other-run' }, server)
    ).toThrow('audience')
    expect(() =>
      captureFederatedKnowledgeAuthority(
        db,
        {
          ...target,
          runtimeEpoch: 'other-epoch',
          origin: { ...target.origin, runtimeEpoch: 'other-epoch' }
        },
        server
      )
    ).toThrow('revoked')
    expect(() =>
      captureFederatedKnowledgeAuthority(db, target, {
        ...server,
        peer_fingerprint: 'other-server'
      })
    ).toThrow('revoked')
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'completed', capability_revoked_at = '2026-12-07T00:00:00Z' WHERE id = ?"
      )
      .run(started.dispatch.id)
    db.db
      .prepare("UPDATE worker_dispatches SET state = 'succeeded' WHERE dispatch_id = ?")
      .run(started.dispatch.id)
    const child = captureFederatedKnowledgeAuthority(
      db,
      { ...target, rootDispatchId: started.dispatch.id, dispatchId: 'ctx_helper' },
      server
    )
    expect(child.delegation).toEqual(delegation)
    expect(() => captureFederatedKnowledgeAuthority(db, target, server)).toThrow('revoked')
    db.db
      .prepare("UPDATE dispatch_contexts SET status = 'failed' WHERE id = ?")
      .run(started.dispatch.id)
    db.db
      .prepare("UPDATE worker_dispatches SET state = 'failed' WHERE dispatch_id = ?")
      .run(started.dispatch.id)
    expect(() => child.assertCurrent()).not.toThrow()
    db.db
      .prepare(
        'UPDATE dispatch_contexts SET consumer_generation = consumer_generation + 1 WHERE id = ?'
      )
      .run(started.dispatch.id)
    expect(() => capture.assertCurrent()).toThrow('revoked')
    expect(() => child.assertCurrent()).toThrow('revoked')
  } finally {
    db.close()
  }
})
