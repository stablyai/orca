import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import '../db/contract-constants'
import '../db/messages/mailbox-routing-page'
import '../db/dispatch-row-writer'
import '../db/attempt-outcome-projection'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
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

function createProjection(targetDb: OrchestrationDb): RuntimeAgentOrchestrationProjection {
  return new RuntimeAgentOrchestrationProjection({
    getDb: () => targetDb,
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
}

it('rebuilds inside the TTL after a question write, even once another reader consumed it', () => {
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'ask',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const handle = mintStructuredWorkerHandle()
  const dispatch = db.dispatches.createDispatchContext({
    taskId: db.tasks.createTask({ runId: run.id, spec: 'Ask the lead' }).id,
    assigneeHandle: handle,
    assigneePaneKey: mintStructuredWorkerPaneKey(WORKER),
    processIncarnation: structuredWorkerProcessIncarnation(WORKER),
    creator: { kind: 'system' },
    maxDepth: 99
  })
  const projection = createProjection(db)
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

  const question = db.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatch.id,
    askerHandle: handle,
    question: 'A or B?'
  })
  const asked = reply.since(before.agentOrchestrationRevision)
  expect(asked.agentOrchestrationRevision).toBe(before.agentOrchestrationRevision + 1)
  expect(asked.agentOrchestrationByPaneKey).not.toEqual(before.agentOrchestrationByPaneKey)

  db.questions.answerQuestion({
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

it('preserves map identity across TTL rebuilds and keeps unchanged dispatch references', () => {
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'multi-worker',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const otherWorker = testOrcaSessionId('d44c9d15-2c4a-4f86-a0b1-5c9e2d7f3b65')
  const handleA = mintStructuredWorkerHandle()
  const paneA = chatPaneKey(WORKER)
  const paneB = chatPaneKey(otherWorker)
  const dispatchA = db.dispatches.createDispatchContext({
    taskId: db.tasks.createTask({ runId: run.id, spec: 'Worker A' }).id,
    assigneeHandle: handleA,
    assigneePaneKey: mintStructuredWorkerPaneKey(WORKER),
    processIncarnation: structuredWorkerProcessIncarnation(WORKER),
    creator: { kind: 'system' },
    maxDepth: 99
  })
  db.dispatches.createDispatchContext({
    taskId: db.tasks.createTask({ runId: run.id, spec: 'Worker B' }).id,
    assigneeHandle: mintStructuredWorkerHandle(),
    assigneePaneKey: mintStructuredWorkerPaneKey(otherWorker),
    processIncarnation: structuredWorkerProcessIncarnation(otherWorker),
    creator: { kind: 'system' },
    maxDepth: 99
  })
  let now = 1_000
  const reply = new AgentOrchestrationGraphRevision(createProjection(db), {
    now: () => now,
    readInputs: createOrchestrationReplyInputs({ getDb: () => db, getSessionRecords: () => null })
  })

  const first = reply.since(undefined)
  const publishedFirst = reply.current()!
  expect(publishedFirst[paneA]).toBeDefined()
  expect(publishedFirst[paneB]).toBeDefined()

  // Crossing the cache TTL without changes must keep the same published map and revision.
  now += 2_000
  expect(reply.since(first.agentOrchestrationRevision)).toEqual({
    agentOrchestrationRevision: first.agentOrchestrationRevision
  })
  expect(reply.current()).toBe(publishedFirst)

  // Updating worker A must bump revision while keeping worker B's exact object reference.
  db.questions.createQuestion({
    runId: run.id,
    dispatchId: dispatchA.id,
    askerHandle: handleA,
    question: 'Proceed?'
  })
  const second = reply.since(first.agentOrchestrationRevision)
  expect(second.agentOrchestrationRevision).toBe(first.agentOrchestrationRevision + 1)
  expect(second.agentOrchestrationByPaneKey?.[paneA]).not.toBe(publishedFirst[paneA])
  expect(second.agentOrchestrationByPaneKey?.[paneB]).toBe(publishedFirst[paneB])
})
