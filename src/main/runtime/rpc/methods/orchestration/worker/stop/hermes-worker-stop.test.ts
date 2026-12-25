import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { observeTerminalWorkerExit } from '../../../../../orchestration/workers/lifecycle/worker-exit-observation'
import {
  createWorkerReleaseFixture,
  workerIncarnation,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

let fixture: WorkerReleaseFixture
let dispatchId: string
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
  dispatchId = (await fixture.startWorker()).dispatchId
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
const paneExits = () =>
  observeTerminalWorkerExit(
    fixture.db,
    fixture.runtime.getRuntimeId(),
    {
      handle: 'term_worker',
      paneKey: workerPaneKey,
      processIncarnation: workerIncarnation,
      error: 'exited',
      options: { workerProcessExited: true },
      processExited: true,
      gone: { reason: 'exited', lastOutput: undefined }
    },
    { getDb: () => fixture.db, isWaitingForMail: () => false, notify: () => {} }
  )

it('closes the pane only after Hermes reports the interrupted turn over', async () => {
  const stopping = stop()
  await vi.advanceTimersByTimeAsync(0)
  expect(fixture.runtime.sendTerminal).toHaveBeenCalledWith(
    'term_worker',
    { interrupt: true },
    expect.anything()
  )
  report('done', { interrupted: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(fixture.runtime.closeTerminal).not.toHaveBeenCalled()

  report('done')
  await expect(stopping).resolves.toMatchObject({ state: 'stopped' })
  expect(fixture.runtime.closeTerminal).toHaveBeenCalledOnce()
})

it.each(['working', 'waiting'] as const)(
  'leaves a %s turn it cannot end unknown, and a lost terminal does not confirm it',
  async (state) => {
    report(state)
    const stopping = stop()
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(stopping).resolves.toMatchObject({ state: 'stop_unknown', processAction: 'none' })
    expect(fixture.runtime.sendTerminal).toHaveBeenCalledTimes(state === 'working' ? 1 : 0)
    expect(fixture.runtime.closeTerminal).not.toHaveBeenCalled()

    fixture.db.reconcileMissingWorkerTerminal(dispatchId, 'The worker terminal is gone.')
    expect(workerState()).toBe('abandoned')
  }
)

it('does not take the pane exiting mid-interrupt as a stop', async () => {
  const stopping = stop()
  await vi.advanceTimersByTimeAsync(0)
  paneExits()
  await vi.advanceTimersByTimeAsync(10_000)
  await expect(stopping).resolves.toMatchObject({ state: 'stop_unknown' })
})
