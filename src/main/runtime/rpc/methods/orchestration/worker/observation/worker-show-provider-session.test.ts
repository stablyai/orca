import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentHookRuntimeDeps } from '../../../../../../agent-hooks/runtime/agent-hook-runtime-deps'
import { AgentHookServer } from '../../../../../../agent-hooks/server/agent-hook-server'
import {
  buildBody,
  postHookEvent
} from '../../../../../../agent-hooks/server/testing/server.test-fixtures'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION,
  HOST_TEST_THREAD,
  hostTestOperationId
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  createWorkerReleaseFixture,
  isStartReceipt,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

vi.mock('../../../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const NOT_REPORTED = {
  providerSessionId: null,
  providerSessionIdUnavailable: 'session_not_reported'
}
const named = (id: string) => ({ providerSessionId: id, providerSessionIdUnavailable: null })

describe('the provider session worker-show names for a Dispatch', () => {
  let hooks: AgentHookServer
  let worker: WorkerReleaseFixture

  const hookDeps = () =>
    agentHookRuntimeDeps(hooks, { read: () => ({ kind: 'unobserved' }) }, () => ({}))

  beforeEach(async () => {
    hooks = new AgentHookServer()
    await hooks.start({ env: 'production' })
    worker = createWorkerReleaseFixture(hookDeps())
    vi.mocked(worker.runtime.getExactWorkerProviderSession).mockRestore()
    worker.runtime.attachAgentStatusStore(hooks)
  })

  afterEach(() => {
    vi.useRealTimers()
    setStructuredAgentSessionHost(null)
    hooks.stop()
    worker.db.close()
    vi.restoreAllMocks()
  })

  /** The OpenCode plugin of the worker's pane posts `event`, `seconds` from now. */
  async function report(event: string, sessionID: string, seconds = 0): Promise<void> {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + seconds * 1_000 })
    const answer = await postHookEvent(
      hooks,
      buildBody(
        { hook_event_name: event, sessionID },
        { paneKey: workerPaneKey, tabId: 'tab_worker', worktreeId: 'repo::worktree' }
      ),
      '/hook/opencode2'
    )
    vi.useRealTimers()
    expect(answer.status).toBe(204)
  }

  const show = (dispatch: string) => worker.call('orchestration.workerShow', { dispatch })

  /** SQLite's own clock stamps a start, so an earlier one is written in. */
  const beganEarlier = (dispatchId: string) =>
    worker.db.db
      .prepare(
        "UPDATE worker_dispatches SET created_at = '2026-12-01 00:00:00' WHERE dispatch_id = ?"
      )
      .run(dispatchId)

  const finish = (work: { taskId: string; dispatchId: string }) =>
    worker.call('orchestration.send', {
      from: 'term_worker',
      to: 'term_coord',
      type: 'worker_done',
      subject: 'done',
      body: 'done',
      payload: JSON.stringify({ ...work, outcome: 'succeeded' })
    })

  async function reuseTerminal(): Promise<{ taskId: string; dispatchId: string }> {
    const task = worker.db.createTask({ spec: 'more work', runId: worker.activeRunId })
    const started = await worker.call('orchestration.workerStart', {
      task: task.id,
      from: 'term_coord',
      terminal: 'term_worker'
    })
    if (!isStartReceipt(started)) {
      throw new Error('worker start returned no receipt')
    }
    return { taskId: task.id, dispatchId: started.dispatchId }
  }

  const closeTerminal = () => {
    worker.goneAfterSettle()
    hooks.clearPaneState(workerPaneKey)
  }

  it("names none that was seen before the Dispatch or in the pane's next process", async () => {
    await report('SessionIdle', 'ses_before', -60)
    const { dispatchId } = await worker.startWorker()
    expect(await show(dispatchId)).toMatchObject({ dispatch: NOT_REPORTED })

    vi.mocked(worker.runtime.getTerminalProcessIncarnation).mockReturnValue('pty-next:process')
    await report('SessionStart', 'ses_next_process')
    expect(await show(dispatchId)).toMatchObject({ dispatch: NOT_REPORTED })
  })

  it('names the current one, then the last one it ran in, whatever its terminal does next', async () => {
    const work = await worker.startWorker()
    await report('SessionStart', 'ses_first')
    expect(await show(work.dispatchId)).toMatchObject({ dispatch: named('ses_first') })

    await report('SessionStart', 'ses_after_clear')
    await finish(work)
    await report('SessionStart', 'ses_of_the_user', 60)
    expect(await show(work.dispatchId)).toMatchObject({ dispatch: named('ses_after_clear') })
    closeTerminal()
    expect(await show(work.dispatchId)).toMatchObject({ dispatch: named('ses_after_clear') })
  })

  it('gives each Dispatch of a reused terminal its own', async () => {
    // Its agent named the session before Orca had tied the pane to the Dispatch.
    await report('SessionStart', 'ses_first', -60)
    const first = await worker.startWorker()
    beganEarlier(first.dispatchId)
    await finish(first)

    const second = await reuseTerminal()
    expect(await show(second.dispatchId)).toMatchObject({ dispatch: NOT_REPORTED })
    await report('SessionStart', 'ses_second')
    await finish(second)

    // Works on in the same session, then exits without a report.
    const third = await reuseTerminal()
    await report('SessionBusy', 'ses_second')
    closeTerminal()

    expect(await show(first.dispatchId)).toMatchObject({ dispatch: named('ses_first') })
    expect(await show(second.dispatchId)).toMatchObject({ dispatch: named('ses_second') })
    expect(await show(third.dispatchId)).toMatchObject({ dispatch: named('ses_second') })
  })

  it("names a chat worker's own through /clear, and once its chat is gone", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: HOST_TEST_NOW })
    const chat = await createQueuedMessageTestRig({
      restartable: true,
      now: () => Date.now(),
      hostDeps: { statusSink: hookDeps().structuredAgentStatusSink }
    })
    setStructuredAgentSessionHost(chat.host)
    const { dispatch } = worker.db.createStartingWorkerDispatch({
      taskSpec: 'work in a chat',
      taskRunId: worker.activeRunId,
      creator: { kind: 'system' },
      maxDepth: 5,
      startOptions: { agent: 'codex' },
      runtimeEpoch: worker.runtime.getRuntimeId()
    })
    worker.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: mintStructuredWorkerHandle(),
      paneKey: mintStructuredWorkerPaneKey(HOST_TEST_SESSION),
      processIncarnation: structuredWorkerProcessIncarnation(HOST_TEST_SESSION),
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      worktreeId: 'workspace-1',
      setupState: 'not_applicable',
      effects: [],
      terminalOwnership: 'created'
    })
    worker.db.markWorkerDispatchReady(dispatch.id)
    beganEarlier(dispatch.id)
    try {
      const brief = await chat.workingSend()
      await eventually(async () =>
        expect(await show(dispatch.id)).toMatchObject({ dispatch: named(HOST_TEST_THREAD) })
      )
      await chat.settleAccepted(brief, 'brief')

      const cleared = await chat.host.conversationCommand(QUEUED_RIG_CALLER, {
        envelope: chat.envelope(
          { command: 'clear' },
          'agentSession.conversationCommand',
          hostTestOperationId()
        ),
        command: 'clear'
      })
      expect(cleared).toMatchObject({ ok: true })
      await chat.workingSend({ fence: 2 })
      const next = expect.stringContaining(`${HOST_TEST_THREAD}-context-`)
      await eventually(() =>
        expect(hooks.getStatusSnapshot()).toMatchObject([{ providerSession: { id: next } }])
      )
      setStructuredAgentSessionHost(null)
      expect(await show(dispatch.id)).toMatchObject({ dispatch: { providerSessionId: next } })
    } finally {
      vi.useRealTimers()
      await chat.dispose()
    }
  })
})
