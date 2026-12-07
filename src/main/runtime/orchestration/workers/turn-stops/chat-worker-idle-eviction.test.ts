import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  WORKER_DOCK_UNVERIFIED_READY_MS,
  workerDockNeedsAttention
} from '../../../../../shared/orchestration/dock/worker-dock'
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
import { sessionWorkerActivity } from '../../../rpc/methods/orchestration/worker/session-worker-projection'
import { sessionWorkerState } from '../../../rpc/methods/orchestration/worker/session-worker-state'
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
  const { sessions, lifetime } = current.host.collaboratorsForTests()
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

  const project = (includeResumeGuidance = false) => {
    const fleet = projectWorkerFleet({
      rows: database.listWorkerTerminalResources({ dispatchIds: [dispatch.id], limit: 1 }),
      attentionFacts: database.getWorkerAttentionFactsForDispatches([dispatch.id], NOW),
      statuses: [],
      observeSession: createSessionWorkerLivenessReader(
        database,
        [],
        undefined,
        includeResumeGuidance ? { includeResumeGuidance: true } : {}
      ),
      limit: 1,
      now: NOW
    })
    const projected = fleet.workers[0]!
    return { worker: projected, durable: fleet.durable.get(dispatch.id)! }
  }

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
    database,
    dispatch,
    run,
    lifetime,
    record: () => current.store.requireWritableRecord(SESSION),
    finishTurn,
    readDock,
    project,
    crashMidTurn
  }
}

it('shows a clean idle worker evicted on quit as Idle across dock, fleet, and activity, and ages it out after a day', async () => {
  const worker = await startWorker()
  await worker.finishTurn('success')
  await worker.current.host.flushAllStreamedEvents({ trigger: 'quit' })

  expect(worker.record().lease.deathEvidence?.evictedIdle).toBe(true)
  // Simulate an Orca restart where the in-memory structured worker registry starts empty.
  structuredWorkerIdentities.forget(HANDLE)

  const dock = worker.readDock()
  expect(dock).toMatchObject({ state: 'idle', stoppable: true, settlement: null })
  expect(workerDockNeedsAttention(dock!.state)).toBe(false)

  // Callers without includeResumeGuidance (crew snapshots, orchestration projections) see the same decision.
  const { worker: projected, durable } = worker.project(false)
  expect(projected).toMatchObject({
    liveness: { verdict: 'exited' },
    stage: { activity: 'done' },
    attention: { requiresAction: false, categories: [] },
    nextAction: { kind: 'none', argv: [] }
  })
  expect(sessionWorkerState(projected, durable)).toBe('working')
  expect(sessionWorkerActivity(projected, SESSION, new Map())).toBe('done')

  // Cleanly evicted idle rows still age out of the dock after WORKER_DOCK_UNVERIFIED_READY_MS.
  worker.database.db
    .prepare('UPDATE worker_dock_facts SET changed_at = ? WHERE dispatch_id = ?')
    .run(Date.now() - WORKER_DOCK_UNVERIFIED_READY_MS - 60_000, worker.dispatch.id)
  expect(worker.readDock()).toBeUndefined()
})

it('does not show Idle when a message races quit eviction or undelivered mail waits after restart', async () => {
  // Send accepted right before quit eviction completes.
  const sendFirst = await startWorker()
  await sendFirst.finishTurn('success')
  const [sentFirst] = await Promise.all([
    sendFirst.current.send('Follow up before quit', undefined, {
      fence: sendFirst.record().lease.runtimeFence
    }).result,
    sendFirst.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  ])
  expect(sentFirst).toMatchObject({ ok: true })
  sendFirst.current.crashRestartHostProcess()
  setStructuredAgentSessionHost(sendFirst.current.host)
  expect(sendFirst.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(sendFirst.readDock()?.state).toBe('unexpected')
  expect(sendFirst.project(false).worker.nextAction.kind).toBe('recover')

  // Quit eviction starts first, then a racing send lands before teardown closes the journal.
  const quitFirst = await startWorker()
  await quitFirst.finishTurn('success')
  const fence = quitFirst.record().lease.runtimeFence
  const [, sentAfter] = await Promise.all([
    quitFirst.current.host.flushAllStreamedEvents({ trigger: 'quit' }),
    quitFirst.current.send('Follow up during quit', undefined, { fence }).result
  ])
  expect(sentAfter).toMatchObject({ ok: true })
  await quitFirst.current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(quitFirst.current.host)
  expect(quitFirst.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(quitFirst.readDock()?.state).toBe('unexpected')
  expect(quitFirst.project(false).worker.nextAction.kind).toBe('recover')

  // Undelivered orchestration mail waiting in orchestration.db blocks Idle too.
  const mailed = await startWorker()
  await mailed.finishTurn('success')
  await mailed.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(mailed.readDock()?.state).toBe('idle')
  mailed.database.insertMessage({
    from: 'term_coordinator',
    to: `dispatch:${mailed.dispatch.id}`,
    subject: 'Next step',
    body: 'Continue with the verification.',
    type: 'status',
    runId: mailed.run.id
  })
  expect(mailed.readDock()?.state).toBe('unexpected')
  expect(mailed.project(false).worker.nextAction.kind).toBe('recover')
})

it('keeps Stopped unexpectedly for mid-turn quit, mid-turn crash, user stop, and failed-turn exits', async () => {
  const evictedMidTurn = await startWorker()
  await evictedMidTurn.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  expect(evictedMidTurn.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(evictedMidTurn.readDock()?.state).toBe('unexpected')

  const crashed = await startWorker()
  await crashed.crashMidTurn()
  expect(crashed.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(crashed.record().lease.deathEvidence?.resumeByMail).toBe(true)
  expect(crashed.readDock()?.state).toBe('unexpected')
  expect(crashed.project(true).worker).toMatchObject({
    attention: { requiresAction: true, categories: ['interruption'] },
    nextAction: { kind: 'recover' }
  })

  const userStopped = await startWorker()
  await userStopped.finishTurn('success')
  await userStopped.current.host.serialize(SESSION, () =>
    userStopped.lifetime.stopAgent(SESSION, { recorded: 'user-stop' })
  )
  expect(userStopped.record().lease.deathEvidence?.evictedIdle).toBeUndefined()
  expect(userStopped.readDock()?.state).toBe('unexpected')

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
