import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { getFollowUpDispatch } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { bindWorkerTerminal } from '../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
import { stopRemoteAttachment } from '../../../../../orchestration/legacy-remote/federated-worker-stop-host'
import { settledWriteStub } from '../../../../../../providers/testing/settled-pty-write-stub'
import { observeTerminalWorkerExit } from '../../../../../orchestration/workers/lifecycle/worker-exit-observation'
import { continueAllUnreadWorkerMail } from '../../messaging/settled-worker-follow-through'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

let fixture: WorkerReleaseFixture
let dispatchId: string
let taskId: string
let rows: AgentStatusIpcPayload[]
let rowListeners: Set<(paneKey: string) => void>
let turnStartedAt: number
const ptyId = 'pty-worker'
const [tabId = '', leafId = ''] = workerPaneKey.split(':')

const report = (state: 'working' | 'waiting' | 'done', extra = {}) => {
  rows = [
    {
      paneKey: workerPaneKey,
      connectionId: null,
      agentType: 'hermes',
      state,
      prompt: '',
      receivedAt: Date.now(),
      stateStartedAt: Date.now(),
      turnStartedAt,
      ...extra
    }
  ]
  for (const listener of rowListeners) {
    listener(workerPaneKey)
  }
}

beforeEach(async () => {
  vi.useFakeTimers()
  rowListeners = new Set()
  fixture = createWorkerReleaseFixture()
  const { runtime } = fixture
  ;({ dispatchId, taskId } = await fixture.startWorker())
  vi.spyOn(runtime.parts.queries, 'showTerminal').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stop reads only these fields of a shown terminal.
    async (handle) => ({ handle, status: 'running', agentIdentity: 'hermes' }) as never
  )
  vi.spyOn(runtime.parts.agents, 'readAgentStatusOfPanes').mockImplementation(() => rows)
  vi.spyOn(runtime.parts.host, 'subscribeAgentStatusRowChanges').mockImplementation((listener) => {
    rowListeners.add(listener)
    return () => rowListeners.delete(listener)
  })
  vi.spyOn(runtime.parts.input, 'sendTerminal').mockImplementation(async (handle) => {
    runtime.parts.records.terminalRunFacts.recordInput(ptyId, 'orchestration', '\x03')
    return { handle, accepted: true, bytesWritten: 1 }
  })
  runtime.parts.registry.registerPty(ptyId, 'repo::worktree', null, {
    tabId,
    leafId,
    incarnationId: workerIncarnation,
    freshSpawn: true,
    launchedAgent: 'hermes'
  })
  runtime.parts.records.registerPreAllocatedHandleForPty(ptyId, 'term_worker')
  runtime.parts.records.terminalRunFacts.recordSpawnCommit({
    id: ptyId,
    incarnationId: workerIncarnation
  })
  type('brief\r')
  turnStartedAt = Date.now()
  report('working')
})

afterEach(() => {
  fixture.db.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const type = (data: string) => {
  fixture.runtime.parts.records.terminalRunFacts.recordInput(ptyId, 'driving', data)
  vi.advanceTimersByTime(2_000)
}
const stop = () => fixture.call('orchestration.workerStop', { dispatch: dispatchId })
const workerState = () => fixture.db.workerDispatches.getWorkerDispatch(dispatchId)?.state
const agentExits = (processExited: boolean) =>
  observeTerminalWorkerExit(
    fixture.db,
    fixture.runtime.parts.host.getRuntimeId(),
    {
      handle: 'term_worker',
      paneKey: workerPaneKey,
      processIncarnation: workerIncarnation,
      error: 'exited',
      options: { workerProcessExited: true },
      processExited,
      processDeathCertified: processExited,
      gone: { reason: 'exited', lastOutput: undefined }
    },
    { getDb: () => fixture.db, isWaitingForMail: () => false, notify: () => {} }
  )
const paneExits = () => agentExits(true)
const devPaneKey = 'tab_dev:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const bindDevTerminal = () => {
  bindWorkerTerminal(fixture.db, {
    dispatchId,
    terminalHandle: 'term_dev',
    paneKey: devPaneKey,
    role: 'created'
  })
  vi.mocked(fixture.runtime.parts.records.getTerminalPaneKey).mockImplementation(
    (handle) =>
      ({ term_coord: coordinatorPaneKey, term_worker: workerPaneKey, term_dev: devPaneKey })[
        handle
      ] ?? null
  )
}
const leaveUnreadMail = () =>
  fixture.db.messages.insertMessage({
    from: 'term_coord',
    to: `dispatch:${dispatchId}`,
    subject: 'never read',
    type: 'status',
    deliveryContract: 'current_delivery'
  })
const bouncedMail = () =>
  fixture.db.db.prepare("SELECT 1 FROM messages WHERE id LIKE 'msg_undelivered_%'").all()
const retry = () =>
  fixture.call('orchestration.workerStart', {
    task: taskId,
    from: 'term_coord',
    agent: 'codex',
    retryOf: dispatchId
  })
const stopWithoutKillingPane = async () => {
  report('waiting')
  vi.mocked(fixture.runtime.parts.tabClose.closeTerminal).mockResolvedValueOnce({
    handle: 'term_worker',
    tabId: 'tab-worker',
    ptyKilled: false
  })
  await expect(stop()).resolves.toMatchObject({ state: 'stop_unknown' })
}

it.each([{}, { interrupted: true }])(
  'closes the pane only after the interrupted turn is reported over (%o)',
  async (extra) => {
    const stopping = stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(fixture.runtime.parts.input.sendTerminal).toHaveBeenCalledWith(
      'term_worker',
      { interrupt: true },
      expect.anything()
    )
    expect(fixture.runtime.parts.tabClose.closeTerminal).not.toHaveBeenCalled()

    report('done', extra)
    await expect(stopping).resolves.toMatchObject({ state: 'stopped' })
    expect(fixture.runtime.parts.tabClose.closeTerminal).toHaveBeenCalledOnce()
  }
)

it.each(['working', 'waiting', null] as const)(
  'closes the pane of a turn it cannot prove ended (%s) but never confirms the stop',
  async (state) => {
    if (state) {
      report(state)
    } else {
      rows = []
    }
    const stopping = stop()
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(stopping).resolves.toMatchObject({
      state: 'stop_unknown',
      processAction: 'closed_agent_terminal'
    })
    expect(fixture.runtime.parts.input.sendTerminal).toHaveBeenCalledTimes(
      state === 'working' ? 1 : 0
    )
    expect(fixture.runtime.parts.tabClose.closeTerminal).toHaveBeenCalledOnce()
    expect(workerState()).toBe('abandoned')
  }
)

it('still knows a worker was stopped when its pane is missing after a restart', async () => {
  await stopWithoutKillingPane()
  fixture.db.terminalRecovery.reconcileMissingWorkerTerminal(
    dispatchId,
    'The worker terminal is gone.'
  )
  expect(fixture.db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
    state: 'abandoned',
    stage: 'agent_turn_unproven'
  })
  expect(fixture.db.workerStops.isWorkerStopRequested(dispatchId)).toBe(true)
})

it.each([
  { when: 'typed during the turn', input: 'next task\r', state: 'stop_unknown' },
  { when: 'only clicked the pane', input: '\x1b[<0;10;10M', state: 'stopped' }
])('reports $state when the user $when', async ({ input, state }) => {
  type(input)
  const stopping = stop()
  await vi.advanceTimersByTimeAsync(0)
  report('done')
  await expect(stopping).resolves.toMatchObject({ state })
  expect(fixture.runtime.parts.tabClose.closeTerminal).toHaveBeenCalledOnce()
  expect(workerState()).toBe(state === 'stopped' ? 'stopped' : 'abandoned')
})

it.each([
  { when: 'finished its brief', state: 'stopped' },
  { when: 'got input during its last turn', input: 'next task\r', state: 'stop_unknown' },
  {
    when: 'only started its session',
    row: { sessionBoundary: true, turnStartedAt: undefined },
    state: 'stop_unknown'
  }
])('reports $state for an idle worker that $when', async ({ input, row, state }) => {
  if (input) {
    type(input)
  }
  report('done', row)
  await expect(stop()).resolves.toMatchObject({ state, processAction: 'closed_agent_terminal' })
  expect(fixture.runtime.parts.input.sendTerminal).not.toHaveBeenCalled()
  expect(fixture.runtime.parts.tabClose.closeTerminal).toHaveBeenCalledOnce()
  expect(workerState()).toBe(state === 'stopped' ? 'stopped' : 'abandoned')
})

it('does not confirm the stop of a worker in a process Orca attached to', async () => {
  fixture.runtime.parts.records.terminalRunFacts.recordSpawnCommit({
    id: ptyId,
    incarnationId: 'reattached',
    isReattach: true
  })
  report('done')
  await expect(stop()).resolves.toMatchObject({ state: 'stop_unknown' })
})

it.each([true, false])(
  'types no mail into the worker once its stop began (pane kept open: %s)',
  async (keptOpen) => {
    const { db, runtime } = fixture
    const write = vi.fn((_ptyId: string, _data: string) => true)
    runtime.parts.ptyHost.setPtyController({
      write,
      writeWithSettlement: settledWriteStub(write),
      kill: () => true,
      getForegroundProcess: async () => 'hermes'
    })
    const pointers = () =>
      write.mock.calls.filter(([, data]) => data.includes(' orchestration check'))
    runtime.parts.graph.attachWindow(1)
    await runtime.parts.graph.syncWindowGraph(1, {
      tabs: [
        { tabId, worktreeId: 'repo::worktree', title: 'Hermes', activeLeafId: leafId, layout: null }
      ],
      leaves: [{ tabId, worktreeId: 'repo::worktree', leafId, paneRuntimeId: 1, ptyId }],
      mountedLeaves: [{ tabId, leafId, paneRuntimeId: 1 }]
    })
    runtime.parts.ingestion.onPtyData(ptyId, '\x1b]0;Hermes working\x07', 1)
    const stopping = stop()
    await vi.advanceTimersByTimeAsync(0)
    leaveUnreadMail()
    runtime.parts.mail.deliverPendingMessagesForHandle(`dispatch:${dispatchId}`)
    if (keptOpen) {
      db.terminalListing.keepWorkerTerminalOpen(workerPaneKey)
    }
    // The turn Ctrl+C ended, then the next one the gateway took from its queue.
    runtime.parts.ingestion.onPtyData(ptyId, '\x1b]0;Hermes ready\x07', 2)
    runtime.parts.ingestion.onPtyData(ptyId, '\x1b]0;Hermes working\x07', 3)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pointers()).toHaveLength(0)

    report('done')
    await expect(stopping).resolves.toMatchObject({ state: keptOpen ? 'stop_unknown' : 'stopped' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pointers()).toHaveLength(0)
    expect(bouncedMail()).toHaveLength(1)
  }
)

it.each([
  { ending: 'done', state: 'stopped' },
  { ending: 'working', state: 'stop_unknown' }
] as const)(
  'reports a remote worker whose turn is last seen $ending as $state',
  async ({ ending, state }) => {
    const { db, runtime } = fixture
    const remoteId = 'ctx_remote000001'
    db.remoteAttachments.createRemoteDispatchAttachment({
      dispatchId: remoteId,
      runId: 'run_remote',
      taskId: 'task_remote',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 3,
      runtimeEpoch: runtime.parts.host.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'attach_1',
        method: 'orchestration.federationAttach',
        payloadHash: 'hash'
      }
    })
    db.remoteAuthority.prepareRemoteAttachmentAuthority({
      dispatchId: remoteId,
      paneKey: workerPaneKey,
      processIncarnation: workerIncarnation,
      worktreeId: 'repo::worktree',
      terminalHandle: 'term_worker',
      setupState: 'not_applicable',
      effects: [],
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'external'
    })
    db.remoteAuthority.markRemoteAttachmentReady(remoteId)

    const stopping = stopRemoteAttachment(runtime, { dispatchId: remoteId })
    await vi.advanceTimersByTimeAsync(0)
    expect(runtime.parts.input.sendTerminal).toHaveBeenCalledOnce()
    report(ending)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(stopping).resolves.toMatchObject({
      state,
      processAction: 'closed_agent_terminal'
    })
  }
)

it.each(['during the interrupt', 'during the close'])(
  'returns a receipt when the pane exits %s',
  async (when) => {
    if (when === 'during the close') {
      report('waiting')
      vi.mocked(fixture.runtime.parts.tabClose.closeTerminal).mockImplementation(async (handle) => {
        paneExits()
        return { handle, tabId: 'tab-worker', ptyKilled: true }
      })
    }
    const stopping = stop()
    await vi.advanceTimersByTimeAsync(0)
    if (when === 'during the interrupt') {
      paneExits()
      report('done')
    }
    await expect(stopping).resolves.toMatchObject({ state: 'stop_unknown' })
  }
)

it('leaves the pane alone when the user keeps it open during the interrupt', async () => {
  const stopping = stop()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(fixture.db.terminalListing.keepWorkerTerminalOpen(workerPaneKey)).toBe(1)
  await vi.advanceTimersByTimeAsync(8_000)

  await expect(stopping).resolves.toMatchObject({ state: 'stop_unknown', processAction: 'none' })
  agentExits(false)
  expect(workerState()).toBe('abandoned')
  expect(fixture.runtime.parts.tabClose.closeTerminal).not.toHaveBeenCalled()
  expect(fixture.db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
    ownership_state: 'owned',
    release_state: 'retained',
    retained_reason: 'user_kept'
  })
})

it.each(['during', 'after'])(
  'settles an unproven stop the same way when the pane exits %s the close',
  async (when) => {
    const { db, runtime } = fixture
    leaveUnreadMail()
    bindDevTerminal()
    report('waiting')
    vi.mocked(runtime.parts.tabClose.closeTerminal).mockImplementation(async (handle) => {
      if (when === 'during' && handle === 'term_worker') {
        paneExits()
      }
      return { handle, tabId: 'tab-worker', ptyKilled: true }
    })
    await expect(stop()).resolves.toMatchObject({ state: 'stop_unknown' })
    if (when === 'after') {
      paneExits()
    }

    expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'abandoned',
      stage: 'agent_turn_unproven'
    })
    expect(db.dispatches.getDispatchContextById(dispatchId)).toMatchObject({
      status: 'failed',
      last_failure: 'stopped',
      failure_count: 0,
      completed_at: expect.any(String)
    })
    expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
      'released'
    )
    expect(bouncedMail()).toHaveLength(1)
    expect(runtime.parts.tabClose.closeTerminal).toHaveBeenCalledWith('term_dev')
    // A helper this worker was still starting must stop with it.
    expect(db.workerStops.isWorkerStopRequested(dispatchId)).toBe(true)
    // A restart must not continue a worker the coordinator stopped.
    continueAllUnreadWorkerMail(runtime, db)
    await vi.advanceTimersByTimeAsync(0)
    expect(getFollowUpDispatch(db, dispatchId)).toBeUndefined()
    expect(runtime.parts.launches.createTerminal).toHaveBeenCalledOnce()
    await expect(retry()).resolves.toMatchObject({ state: 'ready' })
  }
)

it('settles an unproven stop when the agent later quits in its open pane', async () => {
  const { db } = fixture
  leaveUnreadMail()
  await stopWithoutKillingPane()
  expect(bouncedMail()).toHaveLength(1)
  agentExits(false)

  expect(db.workerDispatches.getWorkerDispatch(dispatchId)).toMatchObject({
    state: 'abandoned',
    stage: 'agent_turn_unproven'
  })
  expect(db.dispatches.getDispatchContextById(dispatchId)).toMatchObject({
    status: 'failed',
    last_failure: 'stopped',
    failure_count: 0
  })
  expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
    ownership_state: 'owned',
    release_state: 'not_requested'
  })
  expect(bouncedMail()).toHaveLength(2)

  paneExits()
  expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe(
    'released'
  )
  await expect(retry()).resolves.toMatchObject({ state: 'ready' })
})

it.each([true, false])(
  'worker-release after an unproven stop closes bound terminals unless a follow-up runs (%s)',
  async (followedUp) => {
    const { db, runtime } = fixture
    bindDevTerminal()
    await stopWithoutKillingPane()
    paneExits()
    if (followedUp) {
      await fixture.call('orchestration.send', {
        to: `dispatch:${dispatchId}`,
        from: 'term_coord',
        subject: 'go on',
        body: 'Continue.'
      })
      const followUp = getFollowUpDispatch(db, dispatchId)
      expect(followUp && db.workerDispatches.getWorkerDispatch(followUp.id)?.state).toBe('ready')
    }

    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toMatchObject({ state: 'already_released' })
    expect(
      vi.mocked(runtime.parts.tabClose.closeTerminal).mock.calls.map(([handle]) => handle)
    ).toEqual(followedUp ? ['term_worker'] : ['term_worker', 'term_dev'])
  }
)
