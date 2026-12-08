import { expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { knowledgeDelegationSchema } from '../../../../../shared/knowledge/knowledge-delegation'
import { OrchestrationDb } from '../orchestration-db'
import { captureRemoteKnowledgeAuthority } from './remote-knowledge-authority'
import {
  oweRemoteDispatchStop,
  recordRemoteDispatchState,
  settleRemoteDispatchStop
} from './remote-dispatch-records'
import { adoptRemoteAttempt, recordRemoteStart, reserveRemotePlacement } from './remote-placements'
import { closeRemoteRunLink, openRemoteRunLink, remoteServerPin } from './remote-run-links'

const ROOT = testOrcaSessionId('knowledge-home-authority')
const delegation = knowledgeDelegationSchema.parse({
  format: 'knowledge-delegation-v1',
  rootSessionId: ROOT,
  rootTurnKey: 'captured-turn',
  writesEnabled: false,
  audience: { kind: 'owner-private', botId: 'garden-bot', sessionId: ROOT }
})
const server = {
  environmentId: 'env-knowledge',
  name: 'seeded-server',
  peerFingerprint: 'peer-fingerprint',
  homePeerFingerprint: 'home-fingerprint',
  pairingRevision: 1
}

function fixture(db: OrchestrationDb) {
  const run = db.createRun({
    objective: 'Seeded work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: ROOT
  })
  db.recordBotConversationActsFor(ROOT, { actsFor: [{ kind: 'owner' }] })
  const link = openRemoteRunLink(db, run.id, server)
  reserveRemotePlacement(db, {
    link,
    taskId: 'task_knowledge',
    requestKey: 'start-key',
    create: { spec: 'Seeded work' },
    creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: delegation }
  })
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId: 'task_knowledge',
    dispatchId: 'ctx_knowledge',
    requestKey: 'start-key',
    peerRunId: 'run_peer'
  })
  recordRemoteDispatchState(db, 'ctx_knowledge', {
    status: 'dispatched',
    worker_state: 'ready',
    last_failure: null,
    agent: null
  })
  return {
    conversationId: link.conversation_id,
    dispatchId: 'ctx_knowledge',
    peerRunId: 'run_peer'
  }
}

it('binds remote Knowledge to the proved home snapshot and exact paired Run, fencing even a completed stop intent', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const target = fixture(db)
    const pin = remoteServerPin(server)
    const capture = captureRemoteKnowledgeAuthority(db, target, pin)
    expect(capture.delegation).toEqual(delegation)
    expect(() =>
      captureRemoteKnowledgeAuthority(db, { ...target, peerRunId: 'other-run' }, pin)
    ).toThrow('revoked')
    expect(() =>
      captureRemoteKnowledgeAuthority(db, target, { ...pin, pairing_revision: 2 })
    ).toThrow('revoked')
    const other = db.createRun({
      objective: 'Other Run',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const otherLink = openRemoteRunLink(db, other.id, server)
    expect(() =>
      captureRemoteKnowledgeAuthority(
        db,
        { ...target, conversationId: otherLink.conversation_id },
        pin
      )
    ).toThrow('authority')
    expect(() => capture.assertCurrent()).not.toThrow()
    const stop = oweRemoteDispatchStop(db, target.dispatchId, 'stop-key')
    expect(stop?.stopCount).toBe(1)
    expect(() => capture.assertCurrent()).toThrow('revoked')
    settleRemoteDispatchStop(db, target.dispatchId, 1)
    expect(() => capture.assertCurrent()).toThrow('revoked')
  } finally {
    db.close()
  }
})

it('revokes an in-flight remote capture after scope replacement, terminal state or link closure', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const target = fixture(db)
    const pin = remoteServerPin(server)
    const capture = captureRemoteKnowledgeAuthority(db, target, pin)
    db.db
      .prepare('UPDATE remote_dispatches SET knowledge_audience = ? WHERE dispatch_id = ?')
      .run(JSON.stringify({ ...delegation, writesEnabled: true }), target.dispatchId)
    expect(() => capture.assertCurrent()).toThrow('revoked')
    db.db
      .prepare('UPDATE remote_dispatches SET knowledge_audience = ? WHERE dispatch_id = ?')
      .run(JSON.stringify(delegation), target.dispatchId)
    recordRemoteDispatchState(db, target.dispatchId, {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: null
    })
    expect(() => capture.assertCurrent()).toThrow('revoked')
    recordRemoteDispatchState(db, target.dispatchId, {
      status: 'dispatched',
      worker_state: 'ready',
      last_failure: null,
      agent: null
    })
    closeRemoteRunLink(db, target.conversationId, 'Fixture pairing revoked')
    expect(() => capture.assertCurrent()).toThrow('revoked')
  } finally {
    db.close()
  }
})

it('keeps a remote helper on the proved root audience while fencing the helper independently of the finished parent', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const target = fixture(db)
    const link = db.db
      .prepare('SELECT run_id FROM remote_dispatches WHERE dispatch_id = ?')
      .get(target.dispatchId)
    if (typeof link?.run_id !== 'string') {
      throw new Error('Fixture Run missing')
    }
    const childTask = db.createTask({ runId: link.run_id, spec: 'Seeded helper' })
    const runLink = openRemoteRunLink(db, link.run_id, server)
    adoptRemoteAttempt(db, runLink, {
      dispatchId: 'ctx_helper',
      taskId: childTask.id,
      earlierDispatchId: target.dispatchId
    })
    recordRemoteDispatchState(db, 'ctx_helper', {
      status: 'dispatched',
      worker_state: 'ready',
      last_failure: null,
      agent: null
    })
    recordRemoteDispatchState(db, target.dispatchId, {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: null
    })
    const helper = { ...target, dispatchId: 'ctx_helper', rootDispatchId: target.dispatchId }
    const capture = captureRemoteKnowledgeAuthority(db, helper, remoteServerPin(server))
    expect(capture.delegation).toEqual(delegation)
    expect(() =>
      captureRemoteKnowledgeAuthority(
        db,
        { ...helper, rootDispatchId: 'ctx_helper' },
        remoteServerPin(server)
      )
    ).toThrow('authority')
    oweRemoteDispatchStop(db, 'ctx_helper', 'helper-stop')
    expect(() => capture.assertCurrent()).toThrow('revoked')
  } finally {
    db.close()
  }
})
