import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { buildDispatchPreamble } from '../../../../orchestration/workers/launch/worker-dispatch-preamble'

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
      ...(args.cachedLaunchAgent ? { launchAgent: args.cachedLaunchAgent } : {})
    })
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

  it('includes the orchestration-scoped sandbox bypass when a reused terminal has live foreground agy and empty cached PTY fields, without an extra foreground read', async () => {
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
    expect(receipt.preamble).toContain(
      'Run `orca-dev orchestration` commands (such as `check`, `ask`, `send` / `worker_done`,'
    )
    expect(receipt.preamble).toContain('with the terminal sandbox bypassed (`BypassSandbox: true`)')
    expect(receipt.preamble).not.toContain('Run `orca-dev` commands')
    expect(receipt.preamble).not.toContain('Run `orca` commands')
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

  it('scopes the packaged and dev-mode bypass wording strictly to orchestration commands', () => {
    const packaged = buildDispatchPreamble({
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      taskSpec: 'Reply with hello',
      coordinatorHandle: 'term_coord',
      workerHandle: WORKER_HANDLE,
      runsInAntigravity: true
    })
    expect(packaged).toContain('Run `orca orchestration` commands')
    expect(packaged).not.toContain('Run `orca` commands')

    const dev = buildDispatchPreamble({
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      taskSpec: 'Reply with hello',
      coordinatorHandle: 'term_coord',
      workerHandle: WORKER_HANDLE,
      devMode: true,
      runsInAntigravity: true
    })
    expect(dev).toContain('Run `orca-dev orchestration` commands')
    expect(dev).not.toContain('Run `orca-dev` commands')
  })
})
