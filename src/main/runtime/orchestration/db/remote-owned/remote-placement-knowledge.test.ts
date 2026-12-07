import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  knowledgeDelegationSchema,
  parseKnowledgeDelegation
} from '../../../../../shared/knowledge/knowledge-delegation'
import { OrchestrationDb } from '../orchestration-db'
import { getRemoteDispatch } from './remote-dispatch-records'
import { getProvenRemoteDispatchCreator, getRemotePlacement } from './remote-placement-hold'
import {
  recordRemoteStart,
  reserveRemotePlacement,
  settleRemoteAttemptHere
} from './remote-placements'
import { openRemoteRunLink } from './remote-run-links'

const ROOT = testOrcaSessionId('knowledge-remote-root')
const owner = knowledgeDelegationSchema.parse({
  format: 'knowledge-delegation-v1',
  rootSessionId: ROOT,
  rootTurnKey: 'captured-turn',
  writesEnabled: true,
  audience: { kind: 'owner-private', botId: 'garden-bot', sessionId: ROOT }
})
const conversation = knowledgeDelegationSchema.parse({
  ...owner,
  writesEnabled: false,
  audience: {
    kind: 'conversation',
    botId: 'garden-bot',
    sessionId: '123e4567-e89b-42d3-a456-426614174000',
    sessionKey: 'external-conversation'
  }
})

function fixture(db: OrchestrationDb) {
  const run = db.createRun({
    objective: 'Seeded remote work',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: ROOT
  })
  db.recordBotConversationActsFor(ROOT, { actsFor: [{ kind: 'owner' }] })
  const link = openRemoteRunLink(db, run.id, {
    environmentId: 'env-knowledge',
    name: 'seeded-server',
    peerFingerprint: 'peer-fingerprint',
    homePeerFingerprint: 'home-fingerprint',
    pairingRevision: 1
  })
  return { run, link }
}

it('persists remote reservations and proved receipts without promoting read-only conversation authority on resend', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-remote-knowledge-'))
  const path = join(directory, 'state.sqlite')
  let db = new OrchestrationDb(path)
  try {
    const { link } = fixture(db)
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_knowledge',
      requestKey: 'original-key',
      create: { spec: 'Seeded work' },
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: conversation }
    })
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_knowledge',
      requestKey: 'original-key',
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: owner }
    })
    const receipt = recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: 'task_knowledge',
      dispatchId: 'ctx_knowledge',
      requestKey: 'original-key'
    })
    expect(receipt?.dispatch_id).toBe('ctx_knowledge')
    expect(getRemoteDispatch(db, 'ctx_knowledge')?.asker_proven).toBe(1)
    db.close()
    db = new OrchestrationDb(path)
    expect(
      parseKnowledgeDelegation(getRemotePlacement(db, 'task_knowledge')?.knowledge_audience)
    ).toEqual(conversation)
    expect(
      parseKnowledgeDelegation(getRemoteDispatch(db, 'ctx_knowledge')?.knowledge_audience)
    ).toEqual(conversation)
    const before = getRemotePlacement(db, 'task_knowledge')
    expect(() =>
      reserveRemotePlacement(db, {
        link,
        taskId: 'task_knowledge',
        requestKey: 'original-key',
        creator: {
          kind: 'session',
          orcaSessionId: ROOT,
          knowledgeAudience: { ...owner, audience: { ...owner.audience, botId: 'other-bot' } }
        }
      })
    ).toThrow('scope changed')
    expect(getRemotePlacement(db, 'task_knowledge')).toEqual(before)
    settleRemoteAttemptHere(db, 'ctx_knowledge', 'abandoned')
    const retry = reserveRemotePlacement(db, {
      link,
      taskId: 'task_knowledge',
      requestKey: 'retry-key',
      retryOf: 'ctx_knowledge',
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: owner }
    })
    expect(parseKnowledgeDelegation(retry.placement.knowledge_audience)).toEqual(conversation)
  } finally {
    db.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('uses a local parent snapshot rather than a forged scope supplied for its remote helper', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const { run, link } = fixture(db)
    const task = db.createTask({ runId: run.id, spec: 'Parent work' })
    db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_knowledge_parent',
      assigneePaneKey: 'pane_knowledge_parent',
      processIncarnation: 'process-parent',
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: conversation },
      maxDepth: 4
    })
    const memoryFlush = { flushId: '123e4567-e89b-42d3-a456-426614174099' }
    const child = reserveRemotePlacement(db, {
      link,
      taskId: 'task_remote_helper',
      requestKey: 'helper-key',
      create: { spec: 'Helper work' },
      creator: {
        kind: 'terminal',
        handle: 'term_knowledge_parent',
        knowledgeMemoryFlush: memoryFlush,
        knowledgeAudience: { ...owner, audience: { ...owner.audience, botId: 'forged-bot' } }
      }
    })
    expect(parseKnowledgeDelegation(child.placement.knowledge_audience)).toEqual({
      ...conversation,
      memoryFlush
    })
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_remote_helper',
      requestKey: 'helper-key',
      creator: { kind: 'terminal', handle: 'term_knowledge_parent' }
    })
    expect(
      parseKnowledgeDelegation(getRemotePlacement(db, 'task_remote_helper')?.knowledge_audience)
    ).toEqual({ ...conversation, memoryFlush })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: 'task_remote_helper',
      dispatchId: 'ctx_relocated_helper',
      requestKey: 'helper-key'
    })
    settleRemoteAttemptHere(db, 'ctx_relocated_helper', 'abandoned')
    const local = db.createStartingWorkerDispatch({
      taskId: 'task_remote_helper',
      retryOf: 'ctx_relocated_helper',
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: owner },
      maxDepth: 4,
      startOptions: {}
    })
    expect(parseKnowledgeDelegation(local.dispatch.knowledge_audience)).toEqual({
      ...conversation,
      memoryFlush
    })
    expect(local.dispatch.knowledge_memory_flush).toBe(JSON.stringify(memoryFlush))
    const otherRun = db.createRun({
      objective: 'Different scope',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: ROOT
    })
    const otherTask = db.createTask({
      runId: otherRun.id,
      spec: 'Must not inherit the remote snapshot'
    })
    const other = db.createDispatchContext({
      taskId: otherTask.id,
      assigneeHandle: 'term_other_scope',
      creator: { kind: 'session', orcaSessionId: ROOT },
      maxDepth: 4
    })
    expect(getProvenRemoteDispatchCreator(db, 'ctx_relocated_helper', other.run_id)).toBeUndefined()
    db.db
      .prepare('UPDATE remote_dispatches SET asker_proven=0 WHERE dispatch_id=?')
      .run('ctx_relocated_helper')
    expect(
      getProvenRemoteDispatchCreator(db, 'ctx_relocated_helper', local.dispatch.run_id)
    ).toBeUndefined()
  } finally {
    db.close()
  }
})

it('migrates legacy remote rows without deriving authority from their creator identities', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-remote-knowledge-migration-'))
  const path = join(directory, 'state.sqlite')
  let db = new OrchestrationDb(path)
  try {
    const { link } = fixture(db)
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_legacy',
      requestKey: 'legacy-key',
      create: { spec: 'Legacy work' },
      creator: { kind: 'session', orcaSessionId: ROOT }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: 'task_legacy',
      dispatchId: 'ctx_legacy',
      requestKey: 'legacy-key'
    })
    db.db.exec(
      'ALTER TABLE remote_placements DROP COLUMN knowledge_audience; ALTER TABLE remote_dispatches DROP COLUMN knowledge_audience; PRAGMA user_version=56'
    )
    db.close()
    db = new OrchestrationDb(path)
    reserveRemotePlacement(db, {
      link,
      taskId: 'task_legacy',
      requestKey: 'legacy-key',
      creator: { kind: 'session', orcaSessionId: ROOT, knowledgeAudience: owner }
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId: 'task_legacy',
      dispatchId: 'ctx_legacy',
      requestKey: 'legacy-key'
    })
    expect(getRemotePlacement(db, 'task_legacy')?.knowledge_audience).toBeNull()
    expect(getRemoteDispatch(db, 'ctx_legacy')?.knowledge_audience).toBeNull()
    expect(getRemoteDispatch(db, 'ctx_legacy')?.creator_orca_session_id).toBe(ROOT)
    expect(db.getTask('task_legacy')?.spec).toBe('Legacy work')
  } finally {
    db.close()
    await rm(directory, { recursive: true, force: true })
  }
})
