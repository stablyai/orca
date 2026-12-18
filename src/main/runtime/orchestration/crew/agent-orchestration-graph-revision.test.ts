import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import '../db/contract-constants'
import '../db/messages/mailbox-routing-page'
import '../db/dispatch-row-writer'
import '../db/attempt-outcome-projection'
import { testOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../terminal-authority/structured-sessions/structured-worker-identity'
import { AgentOrchestrationGraphRevision } from './agent-orchestration-graph-revision'
import { createOrchestrationReplyInputs } from './orchestration-reply-inputs'
import { RuntimeAgentOrchestrationProjection } from './runtime-agent-orchestration-projection'

const WORKER = testOrcaSessionId('ce3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
let db: OrchestrationDb

afterEach(() => db.close())

it('rebuilds inside the TTL after a question write, even once another reader consumed it', () => {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'ask',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const handle = mintStructuredWorkerHandle()
  const dispatch = db.createDispatchContext({
    taskId: db.createTask({ runId: run.id, spec: 'Ask the lead' }).id,
    assigneeHandle: handle,
    assigneePaneKey: mintStructuredWorkerPaneKey(WORKER),
    processIncarnation: structuredWorkerProcessIncarnation(WORKER),
    creator: { kind: 'system' },
    maxDepth: 99
  })
  const projection = new RuntimeAgentOrchestrationProjection({
    getDb: () => db,
    getLeaves: () => [],
    getPtys: () => [],
    getSessionRecords: () => null,
    paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
    issueLeafHandle: () => '',
    issuePtyHandle: () => '',
    makePaneKey: () => '',
    getWorktreeId: () => null,
    getHandleForPaneKey: () => null,
    getPaneKey: () => null,
    getDispatchAuthority: () => null,
    getAgentStatusSnapshot: () => []
  })
  // A frozen clock keeps every read inside the TTL.
  const reply = new AgentOrchestrationGraphRevision(projection, {
    now: () => 1_000,
    readInputs: createOrchestrationReplyInputs({ getDb: () => db, getSessionRecords: () => null })
  })

  const before = reply.since(undefined)
  expect(before.agentOrchestrationByPaneKey).toBeDefined()
  expect(reply.since(before.agentOrchestrationRevision)).toEqual({
    agentOrchestrationRevision: before.agentOrchestrationRevision
  })

  const question = db.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: handle,
    question: 'A or B?'
  })
  const asked = reply.since(before.agentOrchestrationRevision)
  expect(asked.agentOrchestrationRevision).toBe(before.agentOrchestrationRevision + 1)
  expect(asked.agentOrchestrationByPaneKey).not.toEqual(before.agentOrchestrationByPaneKey)

  db.answerQuestion({
    messageId: question.message.id,
    runId: run.id,
    body: 'A',
    consumerGeneration: run.consumer_generation
  })
  // A process listing or bot read refreshes the shared facts before the window syncs.
  projection.buildByPaneKey()
  const answered = reply.since(asked.agentOrchestrationRevision)
  expect(answered.agentOrchestrationRevision).toBe(asked.agentOrchestrationRevision + 1)
  expect(answered.agentOrchestrationByPaneKey).not.toEqual(asked.agentOrchestrationByPaneKey)
})

it('current() reuses the cached projection across reads and stays coherent with since() after mutations', () => {
  db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'cache',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const handle = mintStructuredWorkerHandle()
  const dispatch = db.createDispatchContext({
    taskId: db.createTask({ runId: run.id, spec: 'Cache test' }).id,
    assigneeHandle: handle,
    assigneePaneKey: mintStructuredWorkerPaneKey(WORKER),
    processIncarnation: structuredWorkerProcessIncarnation(WORKER),
    creator: { kind: 'system' },
    maxDepth: 99
  })
  const projection = new RuntimeAgentOrchestrationProjection({
    getDb: () => db,
    getLeaves: () => [],
    getPtys: () => [],
    getSessionRecords: () => null,
    paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
    issueLeafHandle: () => '',
    issuePtyHandle: () => '',
    makePaneKey: () => '',
    getWorktreeId: () => null,
    getHandleForPaneKey: () => null,
    getPaneKey: () => null,
    getDispatchAuthority: () => null,
    getAgentStatusSnapshot: () => []
  })
  const reply = new AgentOrchestrationGraphRevision(projection, {
    now: () => 1_000,
    readInputs: createOrchestrationReplyInputs({ getDb: () => db, getSessionRecords: () => null })
  })

  const first = reply.current()
  const second = reply.current()
  expect(first).toBeDefined()
  expect(second).toBe(first)
  const initialSync = reply.since(undefined)
  expect(initialSync.agentOrchestrationByPaneKey).toBe(first)

  db.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: handle,
    question: 'Proceed?'
  })
  const afterQuestion = reply.current()
  expect(afterQuestion).not.toEqual(first)
  // A window syncing from the previous revision still receives the updated projection.
  const nextSync = reply.since(initialSync.agentOrchestrationRevision)
  expect(nextSync.agentOrchestrationRevision).toBe(initialSync.agentOrchestrationRevision + 1)
  expect(nextSync.agentOrchestrationByPaneKey).toBe(afterQuestion)
})
