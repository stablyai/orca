import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalApprovalItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { sendWorkerReport } from '../turn-stops/worker-turn-stop-report'
import {
  answerChatWorkerApproval,
  interruptedOrcaAnswerOutcome
} from './chat-worker-approval-prompt'
import { ChatWorkerApprovalWatch } from './chat-worker-approval-watch'
import { workerApprovalPayload } from './worker-approval'
import { approvalReportId, readApprovalReport } from './worker-approval-report'

const SESSION = testOrcaSessionId('3a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const WORKER = formatOrcaSessionAddress(SESSION)
const TURN: AgentJournalItemIdentity = {
  provider: 'codex',
  threadId: HOST_TEST_THREAD,
  turnId: 'work',
  ordinal: 1
}
const PROMPT: AgentJournalItemIdentity = { ...TURN, ordinal: 2 }
const PROMPT_ID = agentJournalItemKey(PROMPT)
const PROMPT_BODY: AgentJournalApprovalItem = {
  kind: 'approval',
  title: 'Run rm -rf build?',
  detail: null,
  options: [
    { id: 'once', label: 'Allow', intent: 'allow_once' },
    { id: 'session', label: 'Allow for session', intent: 'allow_always', sessionOnly: true },
    { id: 'no', label: 'Deny', intent: 'reject_once' }
  ],
  resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
}

let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined

afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  rig = undefined
  db = undefined
})

/** Answers a reported approval through Orca's real answer path without storing its closing line,
 *  reopens the host from disk, then runs startup adoption. */
async function answerThenAdopt(
  answer: (dispatchId: string) => Promise<unknown>,
  answeredBeforeThisStart: boolean
) {
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'build',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const task = database.createTask({ runId: run.id, spec: 'clean the build' })
  const dispatch = database.createDispatchContext({
    taskId: task.id,
    assigneeHandle: WORKER,
    creator: { kind: 'system' },
    maxDepth: 10
  })
  // The rig attaches with ids minted at its own fixed time; the answer mints a real one.
  let now = () => HOST_TEST_NOW
  const current = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    now: () => now()
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await vi.waitFor(() =>
    expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const events = current.providerEvents()
  events.appendItem(
    TURN,
    { kind: 'turn', turnId: 'work', state: 'running' },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  events.appendItem(PROMPT, PROMPT_BODY, {
    turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(TURN) }
  })
  await current.host.flushStreamedEvents(SESSION)
  const notify = vi.fn()
  sendWorkerReport(
    database,
    { kind: 'local', dispatch },
    {
      from: WORKER,
      reason: 'needs-input',
      lastOutput: undefined,
      approval: workerApprovalPayload({
        approvalId: PROMPT_ID,
        item: PROMPT_BODY,
        worker: { handle: WORKER, dispatchId: dispatch.id, taskId: task.id }
      })
    },
    approvalReportId(dispatch.id, PROMPT_ID, 'open'),
    { getDb: () => database, isWaitingForMail: () => false, notify }
  )
  now = Date.now
  expect(await answer(dispatch.id)).toMatchObject({ ok: true })
  const answered = Date.now()

  await current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(current.host)
  if (answeredBeforeThisStart) {
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(answered))
    vi.spyOn(process, 'uptime').mockReturnValue(0)
  }
  await new ChatWorkerApprovalWatch({
    getDb: () => database,
    notify,
    signal: new AbortController().signal
  }).adopt()
  const row = database.getMessageById(approvalReportId(dispatch.id, PROMPT_ID, 'closed'))
  return row ? readApprovalReport(row) : null
}

const answerAs = (decision: 'allowForSession' | 'deny', byAgent: boolean) => (dispatchId: string) =>
  answerChatWorkerApproval({
    sessionId: SESSION,
    approvalId: PROMPT_ID,
    dispatchId,
    decision,
    byAgent
  })

it.each([
  [
    'the coordinator',
    answerAs('deny', true),
    { by: 'coordinator', decision: 'deny', reason: null, reasonDelivered: false }
  ],
  [
    'a person',
    answerAs('allowForSession', false),
    { by: 'person', decision: 'allow', forSession: true, reason: null, reasonDelivered: false }
  ]
])(
  'closes after a restart the card of a prompt answered by %s just before it',
  async (_who, answer, outcome) => {
    const closed = await answerThenAdopt(answer, true)
    expect(closed?.state).toBe('answered')
    expect(closed?.outcome).toEqual(outcome)
  }
)

it('leaves an answer given since this start to write its own closing line', async () => {
  expect(await answerThenAdopt(answerAs('deny', true), false)).toBeNull()
})

it('names no one for an answer older builds recorded without its answerer', () => {
  const resolution = {
    state: 'resolved',
    selectedOptionId: 'once',
    resolvedBy: 'trusted-local:orchestration:approval:ctx_1',
    resolvedAt: 1
  } as const
  expect(
    interruptedOrcaAnswerOutcome({ revision: 2, body: { ...PROMPT_BODY, resolution } }, 2)
  ).toEqual({ by: 'unknown', decision: 'allow', reason: null, reasonDelivered: false })
})
