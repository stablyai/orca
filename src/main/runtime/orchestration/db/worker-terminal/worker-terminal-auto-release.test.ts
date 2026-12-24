import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentChildWorkEvidence } from '../../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { stopStructuredWorkerForRelease } from '../../../rpc/methods/orchestration/worker/release/structured-worker-release-stop'
import {
  openChatInTurn,
  WorkerAutoReleaseActivity
} from '../../terminal-authority/release/worker-auto-release-activity'
import type { WorkerTerminalReleaseRuntime } from '../../terminal-authority/release/worker-terminal-release-runtime'
import type { WorkerTerminalResourceRow } from '../../terminal-authority/release/worker-terminal-ownership'
import { resolveStructuredWorkerIdentity } from '../../terminal-authority/structured-sessions/structured-worker-authority'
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
  await eventually(() => expect(rig.host.agentRunning(chat)).toBe(true))
  row = settledChatWorker()
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
  db.close()
})

function settledChatWorker(): WorkerTerminalResourceRow {
  const run = db.createRun({
    objective: 'work',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  })
  const task = db.createTask({ runId: run.id, spec: 'work' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: {}
  })
  const resource = db.createWorkerTerminalResourceStatement({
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
  db.armWorkerTerminalAutoReleaseStatement(dispatch.id)
  return resource
}

const deadline = () => db.nextWorkerTerminalAutoReleaseAtMs()
const status = () => rig.host.readStatusSummary(chat)?.status
const releaseState = () => db.getWorkerTerminalResource(row.id)?.release_state

function claimAtDeadline(): number {
  return db.claimDueWorkerTerminalAutoReleases(deadline()!, () => openChatInTurn(chat))
}

async function closeClaimed(): Promise<void> {
  const resource = db.commitWorkerTerminalArchiveForRelease({
    resourceId: row.id,
    dispatchId: row.owner_dispatch_id,
    kind: 'structured_journal',
    content: 'output',
    archiveSource: 'transcript',
    archiveStatus: 'captured'
  })
  await stopStructuredWorkerForRelease({
    structured: resolveStructuredWorkerIdentity(row.terminal_handle, db)!,
    dispatchId: row.owner_dispatch_id,
    resource,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat with no bot or tab reads only these members.
    runtime: {
      forgetStructuredSessionMail: vi.fn(),
      notifyMessageArrived: vi.fn(),
      chatTabPersonOf: () => 'owner',
      closeChatTabs: async () => ({ hostList: true }),
      captureStructuredAgentSessionPresentation: () => ({ raw: null, saved: [] }),
      currentLocalStructuredSessionPresentation: () => null,
      retireStructuredAgentSessionTabFromSnapshot: vi.fn(),
      removeCapturedStructuredSessionSavedTabs: vi.fn()
    } as unknown as WorkerTerminalReleaseRuntime,
    db,
    archiveSource: 'transcript',
    archiveStatus: 'captured'
  })
}

function command(evidence: 'live' | 'ended'): AgentChildWorkEvidence {
  const handle = { idKind: 'task_id', id: 'cmd-1' } as const
  return evidence === 'live'
    ? {
        type: 'live',
        observedAt: HOST_TEST_NOW,
        child: {
          handle,
          kind: 'command',
          residency: 'background',
          state: 'working',
          stoppable: true
        }
      }
    : { type: 'ended', observedAt: HOST_TEST_NOW, handle, outcome: 'succeeded' }
}

it('releases a worker whose chat closed while its last published status was working', async () => {
  await rig.workingSend()
  await eventually(() => expect(status()).toBe('working'))
  expect(deadline()).toBeNull()

  // The close outruns the status read that would have reported the rest.
  const statusRead = Promise.withResolvers<never>()
  vi.spyOn(rig.journal(chat).reads, 'observer').mockReturnValue(statusRead.promise)
  await rig.host.close(chat, 'evict', { evictedBy: 'worker-release' })
  statusRead.reject(new Error('the chat closed'))

  expect(rig.host.hasSession(chat)).toBe(false)
  expect(status()).toBe('working')
  expect(claimAtDeadline()).toBe(1)
  await closeClaimed()
  expect(releaseState()).toBe('released')
})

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

it('restarts the countdown when the background work that refused the close ends', async () => {
  rig.host.publishChildWorkEvidence(chat, [command('live')])
  expect(claimAtDeadline()).toBe(1)
  await closeClaimed()
  expect(releaseState()).toBe('not_requested')
  expect(deadline()).toBeNull()

  rig.host.publishChildWorkEvidence(chat, [command('live')])
  expect(deadline()).toBeNull()

  rig.host.publishChildWorkEvidence(chat, [command('ended')])
  await eventually(() => expect(deadline()).not.toBeNull())
  expect(claimAtDeadline()).toBe(1)
  await closeClaimed()
  expect(releaseState()).toBe('released')
})

it('lets Keep open win over a chat that closes', async () => {
  await rig.workingSend()
  await eventually(() => expect(deadline()).toBeNull())
  expect(db.keepWorkerTerminalOpen(row.pane_key!)).toBe(1)
  await rig.host.close(chat, 'evict', { evictedBy: 'worker-release' })
  expect(deadline()).toBeNull()
  expect(db.getWorkerTerminalResource(row.id)?.retained_reason).toBe('user_kept')
})
