import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { buildDispatchPreamble } from '../../../../orchestration/workers/launch/worker-dispatch-preamble'
import { deliverWorkerDispatchPreamble } from '../worker/start/readiness/deliver-worker-dispatch-preamble'

const WORKER_HANDLE = 'term_worker'
const WORKER_PTY_ID = 'pty_worker'
const WORKER_TAB_ID = 'tab_worker'
const WORKER_LEAF_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const WORKER_PANE_KEY = `${WORKER_TAB_ID}:${WORKER_LEAF_ID}`
const WORKTREE_ID = 'repo_1::/tmp/wt'

function readDispatchReceipt(value: unknown): { injected: boolean; preamble: string } {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('injected' in value) ||
    typeof value.injected !== 'boolean' ||
    !('preamble' in value) ||
    typeof value.preamble !== 'string'
  ) {
    throw new Error('Expected orchestration.dispatch receipt with injected and preamble')
  }
  return { injected: value.injected, preamble: value.preamble }
}

describe('orchestration.dispatch Antigravity sandbox bypass preamble', () => {
  const harness = createOrchestrationRpcHarness()

  afterEach(() => {
    vi.restoreAllMocks()
    harness.cleanup()
  })

  function setupReusedTerminal(args: {
    foregroundProcess: string
    cachedLaunchAgent?: 'antigravity' | 'codex'
    cachedForegroundAgent?: 'antigravity' | 'codex'
    oscTitle?: string
  }) {
    const state = harness.setup()
    const { runtime } = state
    const getForegroundProcess = vi.fn(async () => args.foregroundProcess)
    runtime.setPtyController({
      write: vi.fn(),
      kill: vi.fn(),
      getForegroundProcess
    })
    runtime.registerPty(WORKER_PTY_ID, WORKTREE_ID, null, {
      tabId: WORKER_TAB_ID,
      leafId: WORKER_LEAF_ID,
      terminalHandle: WORKER_HANDLE,
      ...(args.cachedLaunchAgent ? { launchedAgent: args.cachedLaunchAgent, freshSpawn: true } : {})
    })
    if (args.cachedForegroundAgent) {
      const pty = Reflect.get(runtime, 'ptysById')
      if (pty instanceof Map) {
        const record = pty.get(WORKER_PTY_ID)
        if (record && typeof record === 'object') {
          Reflect.set(record, 'foregroundAgent', args.cachedForegroundAgent)
        }
      }
    }
    if (args.oscTitle) {
      runtime.onPtyData(WORKER_PTY_ID, `\x1b]0;${args.oscTitle}\x07`, 1)
    }
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? harness.coordinatorPaneKey
        : handle === WORKER_HANDLE
          ? WORKER_PANE_KEY
          : null
    )
    const delivered: string[] = []
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(async (handle, prompt) => {
      delivered.push(prompt)
      return { handle, accepted: true, bytesWritten: prompt.length }
    })
    return { ...state, getForegroundProcess, delivered }
  }

  it('includes the closed-list sandbox bypass when a reused terminal has live foreground agy and empty cached PTY fields, without an extra foreground read', async () => {
    const { db, ctx, getForegroundProcess, delivered } = setupReusedTerminal({
      foregroundProcess: 'agy'
    })
    const task = db.createTask({ spec: 'Reply with hello' })

    const receipt = readDispatchReceipt(
      await harness.call(
        'orchestration.dispatch',
        {
          task: task.id,
          to: WORKER_HANDLE,
          from: 'term_coord',
          inject: true,
          returnPreamble: true
        },
        ctx
      )
    )

    expect(receipt.injected).toBe(true)
    expect(getForegroundProcess).toHaveBeenCalledTimes(1)
    expect(delivered).toHaveLength(1)
    expect(receipt.preamble).toBe(delivered[0])
    const bypassSection = receipt.preamble.slice(
      receipt.preamble.indexOf('=== CLI COMMANDS ==='),
      receipt.preamble.indexOf('```sh')
    )
    expect(bypassSection).toContain(
      'Run only these `orca-dev orchestration` commands (`check`, `ask`, `send`, `task-update`, `reply`)'
    )
    expect(bypassSection).toContain('with the terminal sandbox bypassed (`BypassSandbox: true`)')
    expect(bypassSection).not.toContain('such as')
    expect(bypassSection).not.toContain('Run `orca-dev` commands')
    expect(bypassSection).not.toContain('Run `orca` commands')
  })

  it('omits the sandbox bypass when live foreground codex overrides stale cached antigravity PTY fields, without an extra foreground read', async () => {
    const { db, ctx, getForegroundProcess, delivered } = setupReusedTerminal({
      foregroundProcess: 'codex',
      cachedLaunchAgent: 'antigravity'
    })
    const task = db.createTask({ spec: 'Reply with hello' })

    const receipt = readDispatchReceipt(
      await harness.call(
        'orchestration.dispatch',
        {
          task: task.id,
          to: WORKER_HANDLE,
          from: 'term_coord',
          inject: true,
          returnPreamble: true
        },
        ctx
      )
    )

    expect(receipt.injected).toBe(true)
    expect(getForegroundProcess).toHaveBeenCalledTimes(1)
    expect(delivered).toHaveLength(1)
    expect(receipt.preamble).toBe(delivered[0])
    expect(receipt.preamble).not.toContain('BypassSandbox')
  })

  it('does not let stale pane titles override cached foregroundAgent in either direction', async () => {
    const codexWithAgyTitle = setupReusedTerminal({
      foregroundProcess: 'codex',
      cachedForegroundAgent: 'codex',
      oscTitle: 'Antigravity'
    })
    const taskA = codexWithAgyTitle.db.createTask({ spec: 'Reply with hello' })
    const receiptA = readDispatchReceipt(
      await harness.call(
        'orchestration.dispatch',
        {
          task: taskA.id,
          to: WORKER_HANDLE,
          from: 'term_coord',
          inject: true,
          returnPreamble: true
        },
        codexWithAgyTitle.ctx
      )
    )
    expect(receiptA.preamble).not.toContain('BypassSandbox')
    harness.cleanup()

    const agyWithCodexTitle = setupReusedTerminal({
      foregroundProcess: 'agy',
      cachedForegroundAgent: 'antigravity',
      oscTitle: 'Codex'
    })
    const taskB = agyWithCodexTitle.db.createTask({ spec: 'Reply with hello' })
    const receiptB = readDispatchReceipt(
      await harness.call(
        'orchestration.dispatch',
        {
          task: taskB.id,
          to: WORKER_HANDLE,
          from: 'term_coord',
          inject: true,
          returnPreamble: true
        },
        agyWithCodexTitle.ctx
      )
    )
    expect(receiptB.preamble).toContain('BypassSandbox: true')
  })

  it('does not let the shared process basename `orca` override cached antigravity', async () => {
    const { db, ctx } = setupReusedTerminal({
      foregroundProcess: 'orca',
      cachedLaunchAgent: 'antigravity'
    })
    const task = db.createTask({ spec: 'Reply with hello' })
    const receipt = readDispatchReceipt(
      await harness.call(
        'orchestration.dispatch',
        {
          task: task.id,
          to: WORKER_HANDLE,
          from: 'term_coord',
          inject: true,
          returnPreamble: true
        },
        ctx
      )
    )
    expect(receipt.preamble).toContain('BypassSandbox: true')
  })

  it('re-checks post-wait live foreground on explicit reused terminal delivery when provider switches during readiness wait', async () => {
    let liveProcess = 'agy'
    const state = harness.setup()
    const { db, runtime, activeRunId } = state
    const getForegroundProcess = vi.fn(async () => liveProcess)
    runtime.setPtyController({
      write: vi.fn(),
      kill: vi.fn(),
      getForegroundProcess
    })
    runtime.registerPty(WORKER_PTY_ID, WORKTREE_ID, null, {
      tabId: WORKER_TAB_ID,
      leafId: WORKER_LEAF_ID,
      terminalHandle: WORKER_HANDLE,
      launchedAgent: 'antigravity',
      freshSpawn: true
    })
    const delivered: string[] = []
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(async (handle, prompt) => {
      delivered.push(prompt)
      return { handle, accepted: true, bytesWritten: prompt.length }
    })

    // Switch provider after admission (during readiness wait): agy -> codex.
    liveProcess = 'codex'
    const { task: task1, dispatch: dispatch1 } = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord' },
      maxDepth: 5,
      taskSpec: 'Reply with hello',
      taskRunId: activeRunId,
      startOptions: { agent: 'antigravity' }
    })
    await deliverWorkerDispatchPreamble({
      runtime,
      db,
      structuredSession: null,
      terminalHandle: WORKER_HANDLE,
      dispatchId: dispatch1.id,
      dispatchDepth: 1,
      runId: activeRunId!,
      taskId: task1.id,
      taskSpec: task1.spec,
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_switch_1',
      launchedAgent: null
    })
    expect(delivered[0]).not.toContain('BypassSandbox')

    // Switch back: codex -> agy (with stale codex launchAgent on the same PTY).
    liveProcess = 'agy'
    const { task: task2, dispatch: dispatch2 } = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord' },
      maxDepth: 5,
      taskSpec: 'Reply with hello again',
      taskRunId: activeRunId,
      startOptions: { agent: 'codex' }
    })
    const ptyMap = Reflect.get(runtime, 'ptysById')
    if (ptyMap instanceof Map) {
      const record = ptyMap.get(WORKER_PTY_ID)
      if (record && typeof record === 'object') {
        Reflect.set(record, 'launchAgent', 'codex')
      }
    }
    await deliverWorkerDispatchPreamble({
      runtime,
      db,
      structuredSession: null,
      terminalHandle: WORKER_HANDLE,
      dispatchId: dispatch2.id,
      dispatchDepth: 1,
      runId: activeRunId!,
      taskId: task2.id,
      taskSpec: task2.spec,
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_switch_2',
      launchedAgent: null
    })
    expect(delivered[1]).toContain('BypassSandbox: true')
  })

  it('scopes the packaged and dev-mode bypass wording strictly to the closed orchestration command list', () => {
    const packaged = buildDispatchPreamble({
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      taskSpec: 'Reply with hello',
      coordinatorHandle: 'term_coord',
      workerHandle: WORKER_HANDLE,
      runsInAntigravity: true
    })
    const bypassSection = packaged.slice(
      packaged.indexOf('=== CLI COMMANDS ==='),
      packaged.indexOf('```sh')
    )
    expect(bypassSection).toContain(
      'Run only these `orca orchestration` commands (`check`, `ask`, `send`, `task-update`, `reply`)'
    )
    expect(bypassSection).not.toContain('such as')
    expect(bypassSection).not.toContain('Run `orca` commands')
    expect(bypassSection).not.toContain('worker-start')
    expect(bypassSection).not.toContain('plugin')

    const dev = buildDispatchPreamble({
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      taskSpec: 'Reply with hello',
      coordinatorHandle: 'term_coord',
      workerHandle: WORKER_HANDLE,
      devMode: true,
      runsInAntigravity: true
    })
    expect(dev).toContain(
      'Run only these `orca-dev orchestration` commands (`check`, `ask`, `send`, `task-update`, `reply`)'
    )
    expect(dev).not.toContain('Run `orca-dev` commands')
  })
})
