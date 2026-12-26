import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { HOST_TEST_THREAD } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { WorkerAutoReleaseActivity } from '../../terminal-authority/release/worker-auto-release-activity'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { OrchestrationDb } from '../orchestration-db'

// The worker identity registry outlives a test, so each test has its own chat.
let chat: string
let db: OrchestrationDb
let rig: QueuedMessageTestRig
let row: WorkerTerminalResourceRow

beforeEach(async () => {
  chat = `chat-${randomUUID()}`
  db = new OrchestrationDb(':memory:')
  const activity = new WorkerAutoReleaseActivity(() => db)
  rig = await createQueuedMessageTestRig({
    sessionId: chat,
    restartable: true,
    hostDeps: {
      onSessionStatusChanged: (summary) => activity.observeChat(summary),
      onSessionAtRest: (sessionId) => activity.observeChatRest(sessionId)
    }
  })
  setStructuredAgentSessionHost(rig.host)
  await eventually(() => expect(rig.host.reads.agentRunning(chat)).toBe(true))
  row = settledChatWorker()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
  db.close()
})

function settledChatWorker(): WorkerTerminalResourceRow {
  const run = db.runs.createRun({
    objective: 'work',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'work' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  const resource = db.workerTerminals.createWorkerTerminalResourceStatement({
    dispatchId: dispatch.id,
    worktreeId: 'wt',
    terminalHandle: mintStructuredWorkerHandle(),
    paneKey: mintStructuredWorkerPaneKey(chat),
    processIncarnation: structuredWorkerProcessIncarnation(chat),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    ownership: 'owned'
  })
  db.db
    .prepare(
      "UPDATE worker_dispatches SET state = 'succeeded', stage = 'settled' WHERE dispatch_id = ?"
    )
    .run(dispatch.id)
  db.terminalAutoRelease.armWorkerTerminalAutoReleaseStatement(dispatch.id)
  return resource
}

const deadline = () => db.terminalAutoRelease.nextWorkerTerminalAutoReleaseAtMs()
const status = () => rig.host.readStatusSummary(chat)?.status

it('keeps the countdown suspended while the chat waits on a question', async () => {
  await rig.workingSend({ sessionId: chat })
  const turn = {
    provider: 'codex',
    threadId: HOST_TEST_THREAD,
    turnId: 'asking',
    ordinal: 0
  } as const
  const events = rig.providerEvents()
  events.appendItem(
    turn,
    { kind: 'turn', turnId: 'asking', state: 'running' },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  events.appendItem(
    { ...turn, ordinal: 1 },
    {
      kind: 'question',
      question: 'Which branch?',
      options: [{ id: 'main', label: 'main' }],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    },
    { turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(turn) } }
  )
  events.publish()
  await eventually(() => expect(status()).toBe('attention'))
  rig.host.deps.onSessionAtRest!(chat)
  expect(deadline()).toBeNull()
})

it('lets Keep open win over a chat that closes', async () => {
  await rig.workingSend()
  await eventually(() => expect(deadline()).toBeNull())
  expect(db.terminalListing.keepWorkerTerminalOpen(row.pane_key!)).toBe(1)
  await rig.host.close(chat, 'evict', { evictedBy: 'worker-release' })
  expect(deadline()).toBeNull()
  expect(db.workerTerminals.getWorkerTerminalResource(row.id)?.retained_reason).toBe('user_kept')
})
