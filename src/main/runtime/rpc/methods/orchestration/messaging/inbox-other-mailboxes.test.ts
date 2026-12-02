import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

const SESSION = '11111111-1111-4111-8111-111111111111'
const WORKER_PANE = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

describe('orchestration.inbox --terminal names the Run and Dispatch mailboxes holding the mail', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('points an empty worker read at its dispatch mailbox and a coordinator read at its run mailbox, and leaves an unknown handle bare', async () => {
    const { db, runtime, ctx, activeRunId } = harness.setup()
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? harness.coordinatorPaneKey
        : handle === 'term_worker'
          ? WORKER_PANE
          : null
    )
    const task = db.createTask({ spec: 'Do the work' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'session', orcaSessionId: SESSION as never },
      maxDepth: 10,
      taskId: task.id,
      startOptions: { agent: 'codex' }
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: WORKER_PANE,
      processIncarnation: 'runtime_test:term_worker:1',
      worktreeId: 'repo_1::/tmp/wt',
      effects: [],
      setupState: 'not_applicable'
    })
    db.markWorkerDispatchReady(dispatch.id)

    db.insertMessage({ from: 'term_helper', to: `dispatch:${dispatch.id}`, subject: 'for worker' })
    db.insertMessage({ from: 'term_helper', to: `run:${activeRunId}`, subject: 'for coordinator' })

    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_worker' }, ctx)
    ).resolves.toEqual({
      messages: [],
      count: 0,
      otherMailboxes: [`dispatch:${dispatch.id}`]
    })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_coord' }, ctx)
    ).resolves.toEqual({
      messages: [],
      count: 0,
      otherMailboxes: [`run:${activeRunId}`]
    })
    await expect(
      harness.call('orchestration.inbox', { terminal: 'term_nobody' }, ctx)
    ).resolves.toEqual({ messages: [], count: 0 })
  })
})
