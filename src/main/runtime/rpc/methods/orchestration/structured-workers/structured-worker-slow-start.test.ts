import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  closeStructuredAgentSessionChild,
  STARTING_AGENT_STOPPING_REASON
} from '../../../../agent-session/lifecycle/structured-agent-session-close'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { observeStructuredSession } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { observeWorkerWorking } from '../../../../orchestration/workers/turn-stops/worker-working-observation'
import { createWorkerLaunchReceipt } from '../worker/start/launch/worker-launch-preferences'
import { EXISTING_WORKTREE_SETUP } from '../worker/start/placement/worker-start-agent-placement'
import { deliverAndSettleWorkerStartReadiness } from '../worker/start/readiness/worker-start-readiness-settlement'
import { sendStructuredWorkerPreamble } from './orchestration-structured-worker-session'
import type * as AwakeClock from '../../../../../power/awake-clock'

// The startup ceiling reads this clock; pinning it keeps a loaded runner from passing the ceiling before the send budget ends.
let pinnedNow: number | null = null
vi.mock('../../../../../power/awake-clock', async (importOriginal) => {
  const actual = await importOriginal<typeof AwakeClock>()
  return { ...actual, awakeNow: () => pinnedNow ?? actual.awakeNow() }
})

let rig: QueuedMessageTestRig | null = null

afterEach(async () => {
  pinnedNow = null
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = null
})

function sendBrief(current: QueuedMessageTestRig) {
  return sendStructuredWorkerPreamble({
    host: current.host,
    sessionId: SESSION,
    dispatchId: 'ctx_slow',
    preamble: 'the brief',
    from: { kind: 'agent', senders: [], orchestration: null },
    budgetMs: 250
  })
}

/** A worker whose agent process is still being acquired: a restarted host holds its next start. */
async function workerWithHeldStart(ceilingMs?: number): Promise<{
  current: QueuedMessageTestRig
  release: () => void
}> {
  const current = await createQueuedMessageTestRig({
    restartable: true,
    ...(ceilingMs ? { hostDeps: { startupLimits: { ceilingMs } } } : {})
  })
  rig = current
  await current.crashRestartHostFromDisk()
  setStructuredAgentSessionHost(current.host)
  // The brief's budget counts from the held start, however late a loaded runner registers it.
  const waitForSettlement = current.host.waitForSendSettlement
  vi.spyOn(current.host, 'waitForSendSettlement').mockImplementation(async (...args) => {
    await eventually(() => expect(current.host.reads.agentStarting(SESSION)).toBe(true))
    return waitForSettlement(...args)
  })
  // The rig's first host already started an agent; count only the held start's acquire from here.
  current.starts.mockClear()
  return { current, release: current.holdNextStart() }
}

function briefSends(current: QueuedMessageTestRig): number {
  return current.dispatch.mock.calls.filter(([input]) =>
    JSON.stringify(input).includes('the brief')
  ).length
}

describe('a structured worker whose agent is slow to start', () => {
  it('reads as starting past the budget, then delivers its brief once when the agent attaches', async () => {
    const { current, release } = await workerWithHeldStart()
    expect(await sendBrief(current)).toMatchObject({ state: 'starting' })
    expect(briefSends(current)).toBe(0)
    release()
    await eventually(() => expect(briefSends(current)).toBe(1))
    await current.host.flushAllStreamedEvents()
    expect(briefSends(current)).toBe(1)
  })

  it('returns from a stop at once while the acquire never settles, without claiming stopped', async () => {
    const { current, release } = await workerWithHeldStart()
    expect(await sendBrief(current)).toMatchObject({ state: 'starting' })
    // Held for the whole stop: the acquire never settles while the stop runs.
    // A close before the acquire begins cancels the start before any spawn; this case needs it held.
    await eventually(() => expect(current.starts).toHaveBeenCalled())
    const closed = await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
    expect(closed).toMatchObject({
      stopped: false,
      closeAttempted: true,
      reason: STARTING_AGENT_STOPPING_REASON
    })
    let ended: boolean | undefined
    void closed.whenStartEnds?.then((stopped) => (ended = stopped))
    await Promise.resolve()
    expect(ended).toBeUndefined()
    expect(observeStructuredSession(SESSION).status).not.toBe('exited')
    // Teardown drains the host's start work, so let the held acquire go.
    release()
    await closed.whenStartEnds
  })

  it('closes the child a cancelled acquire brings up late, then settles stopped', async () => {
    const { current, release } = await workerWithHeldStart()
    expect(await sendBrief(current)).toMatchObject({ state: 'starting' })
    // A close before the acquire begins cancels the start before any spawn; this case needs it held.
    await eventually(() => expect(current.starts).toHaveBeenCalled())
    const closed = await closeStructuredAgentSessionChild(SESSION, { evictedBy: 'worker-stop' })
    expect(closed.stopped).toBe(false)
    // The acquire ignored the abort and returns a live child after the close.
    release()
    expect(await closed.whenStartEnds).toBe(true)
    expect(current.releaseAcquisition).toHaveBeenCalledTimes(1)
    expect(observeStructuredSession(SESSION).status).toBe('exited')
    expect(briefSends(current)).toBe(0)
  })
})

// #83924: seen working before its start was marked unknown, a slow worker ran its task while Orca kept the
// Task blocked and refused its progress notes until the turn ended.
it.each(['ready', 'succeeded'] as const)('keeps a slow worker’s receipt (%s)', async (outcome) => {
  const { current, release } = await workerWithHeldStart()
  const db = new OrchestrationDb(':memory:')
  try {
    const runtime = new OrcaRuntimeService(null)
    runtime.parts.crew.setOrchestrationDb(db)
    const run = db.runs.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_c:leaf_c'
    })
    const { task, dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: 'tab_c:leaf_c' },
      maxDepth: 4,
      taskSpec: 'the brief',
      taskRunId: run.id,
      startOptions: { agent: 'hermes' },
      runtimeEpoch: 'epoch_1'
    })
    const identity = {
      handle: 'structworker_slow',
      sessionId: SESSION,
      agent: 'hermes',
      paneKey: 'tab_w:leaf_w',
      processIncarnation: `structured:${SESSION}`,
      worktreeId: 'repo::worker',
      hostScope: { kind: 'local', hostId: 'local' }
    } as const
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: identity.handle,
      paneKey: identity.paneKey,
      processIncarnation: identity.processIncarnation,
      worktreeId: identity.worktreeId,
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })
    await deliverAndSettleWorkerStartReadiness({
      runtime,
      db,
      run,
      task,
      dispatchId: dispatch.id,
      dispatchDepth: dispatch.depth,
      structuredSession: {
        host: current.host,
        identity,
        fence: current.host.deps.store.requireWritableRecord(SESSION).lease.runtimeFence
      },
      terminalHandle: identity.handle,
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_slow',
      agent: 'hermes',
      launchedAgent: 'hermes',
      setupReceipt: EXISTING_WORKTREE_SETUP,
      launchReceipt: createWorkerLaunchReceipt({ agent: 'hermes', model: 'gpt-5' }),
      mode: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: '' },
      timeoutMs: 250,
      // ast-grep-ignore: test-no-wall-clock -- the start under test measures this deadline against the real clock
      readinessDeadline: Date.now() + 250,
      effects: [],
      terminalRevealWarning: undefined,
      onStage: (stage) => {
        if (stage === 'turn_observation') {
          observeWorkerWorking(db, { kind: 'local', dispatch }, true)
        }
      }
    })
    expect(db.workerDispatches.getWorkerDispatch(dispatch.id)?.state).toBe('start_unknown')

    release()
    await eventually(() => expect(briefSends(current)).toBe(1))
    const { clientMessageId } = current.dispatch.mock.calls[0][0]
    current.host.deps.adapter.readTaskOptions = (input) =>
      input.sessionId === SESSION &&
      input.dispatchId === dispatch.id &&
      input.clientMessageId === clientMessageId
        ? { model: 'openai:gpt-5' }
        : undefined
    if (outcome === 'succeeded') {
      db.workerReports.settleWorkerReport({
        taskId: task.id,
        dispatchId: dispatch.id,
        outcome,
        result: 'done'
      })
    }
    await current.settleAccepted(clientMessageId, 'brief')
    await eventually(() => {
      const worker = db.workerDispatches.getWorkerDispatch(dispatch.id)
      expect(worker?.state).toBe(outcome)
      expect(JSON.parse(worker?.start_options ?? '{}').launch?.effective).toEqual({
        agent: 'hermes',
        model: 'openai:gpt-5',
        effort: null
      })
    })
    expect(db.tasks.getTask(task.id)?.status).toBe(outcome === 'ready' ? 'dispatched' : 'completed')
    expect(briefSends(current)).toBe(1)
  } finally {
    release()
    db.close()
  }
})
