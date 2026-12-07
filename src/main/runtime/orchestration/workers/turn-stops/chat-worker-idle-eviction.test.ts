import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { workerDockNeedsAttention } from '../../../../../shared/orchestration/dock/worker-dock'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { projectWorkerFleet } from '../../../rpc/methods/orchestration/worker/fleet/worker-list-projection'
import { OrchestrationDb } from '../../db/orchestration-db'
import { refreshWorkerDockActivity } from '../../dock/worker-dock-activity'
import { readWorkerDock } from '../../dock/worker-dock-read'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { createSessionWorkerLivenessReader } from '../lifecycle/session-worker-liveness'

const SESSION = testOrcaSessionId('3a4b5c6d-1e2f-4a3b-8c4d-5e6f7a8b9c0d')
const COORDINATOR_SESSION = '22222222-2222-4222-8222-222222222222'
const HANDLE = mintStructuredWorkerHandle()

let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
let lane: AcpStructuredLane | undefined

async function cleanup() {
  lane?.dispose()
  structuredWorkerIdentities.forget(HANDLE)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  lane = undefined
  rig = undefined
  db = undefined
}

afterEach(cleanup)

async function startWorker() {
  await cleanup()
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.createRun({
    objective: 'check build output',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = database.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  database.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: HANDLE,
    paneKey: mintStructuredWorkerPaneKey(SESSION),
    processIncarnation: structuredWorkerProcessIncarnation(SESSION),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: HOST_TEST_LOCATION.workspaceId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.markWorkerDispatchReady(dispatch.id)
  database.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(COORDINATOR_SESSION, dispatch.id)

  const current = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(SESSION, true)
  const { sessions } = current.host.collaboratorsForTests()
  await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
  const child = sessions.get(SESSION)?.child
  const sink = providerTimelineSink(current.providerEvents())
  if (!child?.generation || !sink) {
    throw new Error('expected the attached provider')
  }

  const timeline = new AcpStructuredLane({
    sink,
    sessionId: SESSION,
    agent: 'codex',
    agentName: 'Worker',
    generation: child.generation,
    providerSessionId: 'fixture-thread',
    dialect: OPENCODE_ACP_DIALECT,
    logger: recordingStructuredAgentSessionLogger().logger,
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  lane = timeline
  timeline.apply([{ type: 'turn.open', turn: 'work', at: NOW - 100 }])
  await sink.written?.()

  const finishTurn = async (outcome: 'success' | 'failure', usageLimited = false) => {
    timeline.apply([
      ...(usageLimited
        ? [
            {
              type: 'item.open' as const,
              item: 'usage-limit-work',
              join: { turn: 'work' },
              body: {
                kind: 'status' as const,
                ...agentSessionFailureWords(
                  agentSessionFailureFact('usageLimitReached', {
                    usageLimit: { resetsAt: NOW + 60_000 }
                  }),
                  { surface: 'row' }
                )
              }
            }
          ]
        : []),
      { type: 'turn.end', turn: 'work', state: 'completed', outcome, at: NOW - 1 }
    ])
    await sink.written?.()
  }

  const readDock = () => {
    const party = `orca_session_id:${COORDINATOR_SESSION}`
    refreshWorkerDockActivity(database, party, {
      readAgentStatusOfPanes: () => [],
      readObservedAgentStatusPaneIdentityFn: () => ({ kind: 'unobserved' }),
      getAgentStatusTerminalHandleForPaneKey: () => undefined,
      getTerminalProcessIncarnation: () => null
    })
    return readWorkerDock(database, { party, direction: 'around', currentOnly: true }).rows.find(
      (row) => row.dispatchId === dispatch.id
    )
  }

  const project = () =>
    projectWorkerFleet({
      rows: database.listWorkerTerminalResources({ dispatchIds: [dispatch.id], limit: 1 }),
      attentionFacts: database.getWorkerAttentionFactsForDispatches([dispatch.id], NOW),
      statuses: [],
      observeSession: createSessionWorkerLivenessReader(database, [], undefined, {
        includeResumeGuidance: true
      }),
      limit: 1,
      now: NOW
    }).workers[0]

  const crashMidTurn = async () => {
    timeline.apply([{ type: 'session.ended', verdict: { state: 'interrupted', completedAt: NOW } }])
    await sink.written?.()
    await current.host.handleAdapterEvent({
      type: 'ended',
      sessionId: SESSION,
      cause: 'unexpected-exit',
      reason: 'provider process exited',
      failure: agentSessionFailureFact('providerExited', {
        detail: { text: 'fixture process exit code 42', audience: 'log' }
      }),
      fence: child.fence,
      acquisitionGeneration: child.generation!,
      observedAt: NOW
    })
  }

  return {
    current,
    record: () => current.store.requireWritableRecord(SESSION),
    finishTurn,
    readDock,
    project,
    crashMidTurn
  }
}

it('shows a clean idle worker evicted on quit as Idle with no failure in the dock or fleet', async () => {
  const worker = await startWorker()
  await worker.finishTurn('success')
  await worker.current.host.flushAllStreamedEvents({ trigger: 'quit' })

  expect(worker.record().lease.deathEvidence?.evictedIdle).toBe(true)
  // Simulate an Orca restart where the in-memory structured worker registry starts empty.
  structuredWorkerIdentities.forget(HANDLE)

  const dock = worker.readDock()
  expect(dock).toMatchObject({ state: 'idle', stoppable: true, settlement: null })
  expect(workerDockNeedsAttention(dock!.state)).toBe(false)
  expect(worker.project()).toMatchObject({
    liveness: { verdict: 'exited' },
    attention: { requiresAction: false, categories: [] },
    nextAction: { kind: 'none', argv: [] }
  })
})

it('keeps Stopped unexpectedly when a worker is evicted or crashes mid-turn', async () => {
  const evicted = await startWorker()
  await evicted.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(evicted.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(evicted.readDock()?.state).toBe('unexpected')

  const crashed = await startWorker()
  await crashed.crashMidTurn()
  expect(crashed.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(crashed.record().lease.deathEvidence?.resumeByMail).toBe(true)
  expect(crashed.readDock()?.state).toBe('unexpected')
  expect(crashed.project()).toMatchObject({
    attention: { requiresAction: true, categories: ['interruption'] },
    nextAction: { kind: 'recover' }
  })
})

it('keeps failure visibility when a worker exits after a failed turn', async () => {
  const usageLimited = await startWorker()
  await usageLimited.finishTurn('failure', true)
  await usageLimited.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(usageLimited.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(usageLimited.readDock()?.state).toBe('unexpected')

  const failedTurn = await startWorker()
  await failedTurn.finishTurn('failure', false)
  await failedTurn.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(failedTurn.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(failedTurn.readDock()?.state).toBe('unexpected')
})
