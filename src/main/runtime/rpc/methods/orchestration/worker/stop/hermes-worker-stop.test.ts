import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { getFollowUpDispatch } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { bindWorkerTerminal } from '../../../../../orchestration/db/worker-terminal/worker-bound-terminals'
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
let rowChanged: (paneKey: string) => void

const report = (state: 'working' | 'waiting' | 'done', extra = {}) => {
  rows = [
    {
      paneKey: workerPaneKey,
      connectionId: null,
      agentType: 'hermes',
      state,
      prompt: '',
      receivedAt: 1,
      stateStartedAt: 1,
      ...extra
    }
  ]
  rowChanged(workerPaneKey)
}

beforeEach(async () => {
  vi.useFakeTimers()
  rowChanged = () => {}
  fixture = createWorkerReleaseFixture()
  const { runtime } = fixture
  ;({ dispatchId, taskId } = await fixture.startWorker())
  vi.spyOn(runtime, 'showTerminal').mockImplementation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stop reads only these fields of a shown terminal.
    async (handle) => ({ handle, status: 'running', agentIdentity: 'hermes' }) as never
  )
  vi.spyOn(runtime, 'readAgentStatusOfPanes').mockImplementation(() => rows)
  vi.spyOn(runtime, 'subscribeAgentStatusRowChanges').mockImplementation((listener) => {
    rowChanged = listener
    return () => {}
  })
  vi.spyOn(runtime, 'sendTerminal').mockResolvedValue({
    handle: 'term_worker',
    accepted: true,
    bytesWritten: 1
  })
  report('working')
})

afterEach(() => {
  fixture.db.close()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const stop = () => fixture.call('orchestration.workerStop', { dispatch: dispatchId })
const workerState = () => fixture.db.getWorkerDispatch(dispatchId)?.state
const agentExits = (processExited: boolean) =>
  observeTerminalWorkerExit(
    fixture.db,
    fixture.runtime.getRuntimeId(),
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
  vi.mocked(fixture.runtime.getTerminalPaneKey).mockImplementation(
    (handle) =>
      ({ term_coord: coordinatorPaneKey, term_worker: workerPaneKey, term_dev: devPaneKey })[
        handle
      ] ?? null
  )
}
const leaveUnreadMail = () =>
  fixture.db.insertMessage({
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
  vi.mocked(fixture.runtime.closeTerminal).mockResolvedValueOnce({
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
    expect(fixture.runtime.sendTerminal).toHaveBeenCalledWith(
      'term_worker',
      { interrupt: true },
      expect.anything()
    )
    expect(fixture.runtime.closeTerminal).not.toHaveBeenCalled()

    report('done', extra)
    await expect(stopping).resolves.toMatchObject({ state: 'stopped' })
    expect(fixture.runtime.closeTerminal).toHaveBeenCalledOnce()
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
    expect(fixture.runtime.sendTerminal).toHaveBeenCalledTimes(state === 'working' ? 1 : 0)
    expect(fixture.runtime.closeTerminal).toHaveBeenCalledOnce()

    fixture.db.reconcileMissingWorkerTerminal(dispatchId, 'The worker terminal is gone.')
    expect(workerState()).toBe('abandoned')
  }
)

it.each(['during the interrupt', 'during the close'])(
  'returns a receipt when the pane exits %s',
  async (when) => {
    if (when === 'during the close') {
      report('waiting')
      vi.mocked(fixture.runtime.closeTerminal).mockImplementation(async (handle) => {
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
  expect(fixture.db.keepWorkerTerminalOpen(workerPaneKey)).toBe(1)
  await vi.advanceTimersByTimeAsync(8_000)

  await expect(stopping).resolves.toMatchObject({ state: 'stop_unknown', processAction: 'none' })
  agentExits(false)
  expect(workerState()).toBe('abandoned')
  expect(fixture.runtime.closeTerminal).not.toHaveBeenCalled()
  expect(fixture.db.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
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
    vi.mocked(runtime.closeTerminal).mockImplementation(async (handle) => {
      if (when === 'during' && handle === 'term_worker') {
        paneExits()
      }
      return { handle, tabId: 'tab-worker', ptyKilled: true }
    })
    await expect(stop()).resolves.toMatchObject({ state: 'stop_unknown' })
    if (when === 'after') {
      paneExits()
    }

    expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
      state: 'abandoned',
      stage: 'agent_turn_unproven'
    })
    expect(db.getDispatchContextById(dispatchId)).toMatchObject({
      status: 'failed',
      last_failure: 'stopped',
      failure_count: 0,
      completed_at: expect.any(String)
    })
    expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('released')
    expect(bouncedMail()).toHaveLength(1)
    expect(runtime.closeTerminal).toHaveBeenCalledWith('term_dev')
    // A helper this worker was still starting must stop with it.
    expect(db.isWorkerStopRequested(dispatchId)).toBe(true)
    // A restart must not continue a worker the coordinator stopped.
    continueAllUnreadWorkerMail(runtime, db)
    await vi.advanceTimersByTimeAsync(0)
    expect(getFollowUpDispatch(db, dispatchId)).toBeUndefined()
    expect(runtime.createTerminal).toHaveBeenCalledOnce()
    await expect(retry()).resolves.toMatchObject({ state: 'ready' })
  }
)

it('settles an unproven stop when the agent later quits in its open pane', async () => {
  const { db } = fixture
  leaveUnreadMail()
  await stopWithoutKillingPane()
  agentExits(false)

  expect(db.getWorkerDispatch(dispatchId)).toMatchObject({
    state: 'abandoned',
    stage: 'agent_turn_unproven'
  })
  expect(db.getDispatchContextById(dispatchId)).toMatchObject({
    status: 'failed',
    last_failure: 'stopped',
    failure_count: 0
  })
  expect(db.getWorkerTerminalResourceByOwner(dispatchId)).toMatchObject({
    ownership_state: 'owned',
    release_state: 'not_requested'
  })
  expect(bouncedMail()).toHaveLength(1)

  paneExits()
  expect(db.getWorkerTerminalResourceByOwner(dispatchId)?.release_state).toBe('released')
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
      expect(followUp && db.getWorkerDispatch(followUp.id)?.state).toBe('ready')
    }

    await expect(
      fixture.call('orchestration.workerRelease', { dispatch: dispatchId })
    ).resolves.toMatchObject({ state: 'already_released' })
    expect(vi.mocked(runtime.closeTerminal).mock.calls.map(([handle]) => handle)).toEqual(
      followedUp ? ['term_worker'] : ['term_worker', 'term_dev']
    )
  }
)
