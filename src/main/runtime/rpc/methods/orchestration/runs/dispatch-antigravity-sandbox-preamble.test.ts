import { afterEach, describe, expect, it, vi } from 'vitest'

import { OrcaRuntimeService } from '../../../../orca-runtime'
import { partialRuntimeStore } from '../../../../construction/test-context/runtime-store-partial-fixture'
import { registerBoundPty } from '../../../../terminal/layout/bind-first-pane.test-fixture'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import '../../../../orchestration/db/contract-constants'
import '../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../orchestration/db/dispatch-row-writer'
import '../../../../orchestration/db/attempt-outcome-projection'
import { ORCHESTRATION_METHODS } from '../orchestration'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../core'
import { COORDINATOR_PANE_KEY } from '../rpc-test-harness'
import { buildDispatchPreamble } from '../../../../orchestration/workers/launch/worker-dispatch-preamble'
import { deliverWorkerDispatchPreamble } from '../worker/start/readiness/deliver-worker-dispatch-preamble'
import { getOrcaDispatchBriefPointerDispatchId } from '../../../../../../shared/orchestration/workers/dispatch-brief-pointer'
import type { TerminalAgent } from '../../../../../../shared/agent-status/identity/terminal-agent'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { parseDispatchBriefContext } from '../../../../orchestration/db/dispatch-context/dispatch-brief'

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

/** Pin the platform: native Windows delivers a brief pointer instead of the inline preamble. */
function onPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

const WORKER_HANDLE = 'term_worker'
const WORKER_PTY_ID = 'pty_worker'
const WORKER_TAB_ID = 'tab_worker'
const WORKER_LEAF_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const WORKER_PANE_KEY = `${WORKER_TAB_ID}:${WORKER_LEAF_ID}`
const WORKTREE_ID = 'repo_1::/tmp/wt'

class TestRuntime extends OrcaRuntimeService {
  setPtyAgents(
    ptyId: string,
    agents: { foregroundAgent?: TerminalAgent | null; launchAgent?: TuiAgent | null }
  ): void {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      throw new Error(`Expected registered PTY ${ptyId}`)
    }
    if (agents.foregroundAgent !== undefined) {
      pty.foregroundAgent = agents.foregroundAgent
    }
    if (agents.launchAgent !== undefined) {
      pty.launchAgent = agents.launchAgent
    }
  }
}

function readDispatchReceipt(value: unknown): {
  injected: boolean
  preamble: string
  dispatchId: string
} {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('injected' in value) ||
    typeof value.injected !== 'boolean' ||
    !('preamble' in value) ||
    typeof value.preamble !== 'string' ||
    !('dispatch' in value) ||
    typeof value.dispatch !== 'object' ||
    value.dispatch === null ||
    !('id' in value.dispatch) ||
    typeof value.dispatch.id !== 'string'
  ) {
    throw new Error('Expected orchestration.dispatch receipt with injected, preamble and dispatch')
  }
  return { injected: value.injected, preamble: value.preamble, dispatchId: value.dispatch.id }
}

function callDispatch(params: Record<string, unknown>, ctx: RpcContext): Promise<unknown> {
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
    (entry) => entry.name === 'orchestration.dispatch'
  )
  if (!method || isStreamingMethod(method)) {
    throw new Error('Expected orchestration.dispatch method')
  }
  const parsed = method.params ? method.params.parse(params) : params
  return Promise.resolve(method.handler(parsed, ctx))
}

async function readDeliveredPreamble(prompt: string, ctx: RpcContext): Promise<string> {
  const dispatch = getOrcaDispatchBriefPointerDispatchId(prompt)
  if (!dispatch) {
    return prompt
  }
  const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
    (entry) => entry.name === 'orchestration.brief'
  )
  if (!method || isStreamingMethod(method)) {
    throw new Error('Expected orchestration.brief method')
  }
  const params = { dispatch }
  const result: unknown = await method.handler(method.params?.parse(params) ?? params, ctx)
  if (
    typeof result !== 'object' ||
    !result ||
    !('preamble' in result) ||
    typeof result.preamble !== 'string'
  ) {
    throw new Error('Expected the worker to receive the stored preamble')
  }
  return result.preamble
}

describe('orchestration.dispatch Antigravity sandbox bypass preamble', () => {
  const openDbs: OrchestrationDb[] = []

  afterEach(() => {
    Object.defineProperty(process, 'platform', originalPlatform)
    vi.restoreAllMocks()
    while (openDbs.length > 0) {
      openDbs.pop()?.close()
    }
  })

  function createRuntimeFixture() {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const runtime = new TestRuntime(partialRuntimeStore({}))
    runtime.setOrchestrationDb(db)
    const activeRunId = db.createRun({
      objective: 'Test Run',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: COORDINATOR_PANE_KEY
    }).id
    vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
      handle.startsWith('term_') ? `runtime_test:${handle}:1` : null
    )
    return { db, runtime, ctx: { runtime } satisfies RpcContext, activeRunId }
  }

  function setupReusedTerminal(args: {
    foregroundProcess: string
    cachedLaunchAgent?: 'antigravity' | 'codex'
    cachedForegroundAgent?: 'antigravity' | 'codex'
    oscTitle?: string
  }) {
    const state = createRuntimeFixture()
    const { runtime } = state
    const getForegroundProcess = vi.fn(async () => args.foregroundProcess)
    runtime.setPtyController({
      write: vi.fn(),
      kill: vi.fn(),
      getForegroundProcess
    })
    registerBoundPty(runtime, WORKER_PTY_ID, WORKTREE_ID, null, {
      tabId: WORKER_TAB_ID,
      leafId: WORKER_LEAF_ID,
      terminalHandle: WORKER_HANDLE,
      ...(args.cachedLaunchAgent ? { launchedAgent: args.cachedLaunchAgent, freshSpawn: true } : {})
    })
    if (args.cachedForegroundAgent) {
      runtime.setPtyAgents(WORKER_PTY_ID, { foregroundAgent: args.cachedForegroundAgent })
    }
    if (args.oscTitle) {
      runtime.onPtyData(WORKER_PTY_ID, `\x1b]0;${args.oscTitle}\x07`, 1)
    }
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? COORDINATOR_PANE_KEY
        : handle === WORKER_HANDLE
          ? WORKER_PANE_KEY
          : null
    )
    vi.spyOn(runtime, 'getLiveTerminalPaneKey').mockImplementation((handle) =>
      runtime.getTerminalPaneKey(handle)
    )
    const delivered: string[] = []
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(async (handle, prompt) => {
      delivered.push(prompt)
      return { handle, accepted: true, bytesWritten: prompt.length }
    })
    return { ...state, getForegroundProcess, delivered }
  }

  it('includes the closed-list sandbox bypass when a reused terminal has live foreground agy and empty cached PTY fields, without an extra foreground read', async () => {
    onPlatform('darwin')
    const { db, ctx, activeRunId, getForegroundProcess, delivered } = setupReusedTerminal({
      foregroundProcess: 'agy'
    })
    const task = db.createTask({ spec: 'Reply with hello', runId: activeRunId })

    const receipt = readDispatchReceipt(
      await callDispatch(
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
    expect(delivered).toHaveLength(1)
    expect(await readDeliveredPreamble(delivered[0], ctx)).toBe(receipt.preamble)
    expect(getForegroundProcess).toHaveBeenCalledTimes(1)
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
    onPlatform('darwin')
    const { db, ctx, activeRunId, getForegroundProcess, delivered } = setupReusedTerminal({
      foregroundProcess: 'codex',
      cachedLaunchAgent: 'antigravity'
    })
    const task = db.createTask({ spec: 'Reply with hello', runId: activeRunId })

    const receipt = readDispatchReceipt(
      await callDispatch(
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
    expect(delivered).toHaveLength(1)
    expect(await readDeliveredPreamble(delivered[0], ctx)).toBe(receipt.preamble)
    expect(getForegroundProcess).toHaveBeenCalledTimes(1)
    expect(receipt.preamble).not.toContain('BypassSandbox')
  })

  it('sends the Windows brief pointer and records the live agent its brief is rebuilt from', async () => {
    onPlatform('win32')
    const agy = setupReusedTerminal({ foregroundProcess: 'agy' })
    const agyTask = agy.db.createTask({ spec: 'Reply with hello', runId: agy.activeRunId })
    const agyReceipt = readDispatchReceipt(
      await callDispatch(
        {
          task: agyTask.id,
          to: WORKER_HANDLE,
          from: 'term_coord',
          inject: true,
          returnPreamble: true
        },
        agy.ctx
      )
    )

    expect(agyReceipt.injected).toBe(true)
    expect(agy.delivered).toHaveLength(1)
    expect(agy.delivered[0]).toBe(
      'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task ' +
        `from Orca by running \`orca-dev orchestration brief --dispatch ${agyReceipt.dispatchId}\`, ` +
        'then follow it.'
    )
    expect(getOrcaDispatchBriefPointerDispatchId(agy.delivered[0])).toBe(agyReceipt.dispatchId)
    // The coordinator still gets the full preamble, bypass wording included.
    expect(agyReceipt.preamble).toContain('=== CLI COMMANDS ===')
    expect(agyReceipt.preamble).toContain('BypassSandbox: true')
    expect(
      parseDispatchBriefContext(agy.db.getDispatchContextById(agyReceipt.dispatchId)?.brief_context)
    ).toEqual({ runsInAntigravity: true })

    const codex = setupReusedTerminal({ foregroundProcess: 'codex' })
    const codexTask = codex.db.createTask({ spec: 'Reply with hello', runId: codex.activeRunId })
    const codexReceipt = readDispatchReceipt(
      await callDispatch(
        {
          task: codexTask.id,
          to: WORKER_HANDLE,
          from: 'term_coord',
          inject: true,
          returnPreamble: true
        },
        codex.ctx
      )
    )

    expect(codex.delivered).toHaveLength(1)
    expect(getOrcaDispatchBriefPointerDispatchId(codex.delivered[0])).toBe(codexReceipt.dispatchId)
    expect(codexReceipt.preamble).not.toContain('BypassSandbox')
    expect(
      parseDispatchBriefContext(
        codex.db.getDispatchContextById(codexReceipt.dispatchId)?.brief_context
      )
    ).toEqual({ runsInAntigravity: false })
  })

  it('does not let stale pane titles override cached foregroundAgent in either direction', async () => {
    const codexWithAgyTitle = setupReusedTerminal({
      foregroundProcess: 'codex',
      cachedForegroundAgent: 'codex',
      oscTitle: 'Antigravity'
    })
    const taskA = codexWithAgyTitle.db.createTask({
      spec: 'Reply with hello',
      runId: codexWithAgyTitle.activeRunId
    })
    const receiptA = readDispatchReceipt(
      await callDispatch(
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

    const agyWithCodexTitle = setupReusedTerminal({
      foregroundProcess: 'agy',
      cachedForegroundAgent: 'antigravity',
      oscTitle: 'Codex'
    })
    const taskB = agyWithCodexTitle.db.createTask({
      spec: 'Reply with hello',
      runId: agyWithCodexTitle.activeRunId
    })
    const receiptB = readDispatchReceipt(
      await callDispatch(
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
    const { db, ctx, activeRunId } = setupReusedTerminal({
      foregroundProcess: 'orca',
      cachedLaunchAgent: 'antigravity'
    })
    const task = db.createTask({ spec: 'Reply with hello', runId: activeRunId })
    const receipt = readDispatchReceipt(
      await callDispatch(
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

  it('re-checks post-wait live foreground on explicit reused mounted pane handles when provider switches during readiness wait', async () => {
    onPlatform('darwin')
    let liveProcess = 'agy'
    const { db, runtime, activeRunId } = createRuntimeFixture()
    const getForegroundProcess = vi.fn(async () => liveProcess)
    runtime.setPtyController({
      write: vi.fn(),
      kill: vi.fn(),
      getForegroundProcess
    })
    runtime.attachWindow(1)
    // Register PTY without a runtime-owned handle; mount it as a renderer-owned pane leaf.
    runtime.registerPty(WORKER_PTY_ID, WORKTREE_ID, null, {
      tabId: WORKER_TAB_ID,
      leafId: WORKER_LEAF_ID,
      launchedAgent: 'antigravity',
      freshSpawn: true
    })
    await runtime.syncWindowGraph(1, {
      tabs: [
        {
          tabId: WORKER_TAB_ID,
          worktreeId: WORKTREE_ID,
          title: 'Terminal 1',
          activeLeafId: WORKER_LEAF_ID,
          layout: { type: 'leaf', leafId: WORKER_LEAF_ID }
        }
      ],
      leaves: [
        {
          tabId: WORKER_TAB_ID,
          worktreeId: WORKTREE_ID,
          leafId: WORKER_LEAF_ID,
          paneRuntimeId: 1,
          ptyId: WORKER_PTY_ID,
          paneTitle: null,
          title: 'Terminal 1'
        }
      ]
    })
    const mountedHandle = (await runtime.listTerminals(`id:${WORKTREE_ID}`)).terminals[0]?.handle
    expect(mountedHandle).toBeTruthy()
    if (!mountedHandle) {
      return
    }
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
      terminalHandle: mountedHandle,
      dispatchId: dispatch1.id,
      dispatchDepth: 1,
      runId: activeRunId,
      taskId: task1.id,
      taskSpec: task1.spec,
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_switch_1',
      launchedAgent: null
    })
    expect(await readDeliveredPreamble(delivered[0], { runtime })).not.toContain('BypassSandbox')

    // Switch back: codex -> agy with stale cached codex launchAgent on the same mounted pane.
    liveProcess = 'agy'
    runtime.setPtyAgents(WORKER_PTY_ID, { launchAgent: 'codex' })
    const { task: task2, dispatch: dispatch2 } = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord' },
      maxDepth: 5,
      taskSpec: 'Reply with hello again',
      taskRunId: activeRunId,
      startOptions: { agent: 'codex' }
    })
    await deliverWorkerDispatchPreamble({
      runtime,
      db,
      structuredSession: null,
      terminalHandle: mountedHandle,
      dispatchId: dispatch2.id,
      dispatchDepth: 1,
      runId: activeRunId,
      taskId: task2.id,
      taskSpec: task2.spec,
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_switch_2',
      launchedAgent: null
    })
    expect(await readDeliveredPreamble(delivered[1], { runtime })).toContain('BypassSandbox: true')
  })

  it('clears stale cached foregroundAgent when a fresh Antigravity spawn reuses a PTY that previously ran codex', () => {
    const { runtime } = createRuntimeFixture()
    runtime.registerPty(WORKER_PTY_ID, WORKTREE_ID, null, {
      tabId: WORKER_TAB_ID,
      leafId: WORKER_LEAF_ID,
      terminalHandle: WORKER_HANDLE
    })
    runtime.setPtyAgents(WORKER_PTY_ID, { foregroundAgent: 'codex' })
    expect(runtime.getTerminalOrchestrationCliTarget(WORKER_HANDLE).runsInAntigravity).toBe(false)

    runtime.registerPty(WORKER_PTY_ID, WORKTREE_ID, null, {
      tabId: WORKER_TAB_ID,
      leafId: WORKER_LEAF_ID,
      terminalHandle: WORKER_HANDLE,
      launchedAgent: 'antigravity',
      freshSpawn: true
    })
    expect(runtime.getTerminalOrchestrationCliTarget(WORKER_HANDLE).runsInAntigravity).toBe(true)
  })

  it('scopes bypass wording to the closed orchestration list and avoids conflicting blanket Windows escalation on Antigravity', () => {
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

    const windowsAgy = buildDispatchPreamble({
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      taskSpec: 'Reply with hello',
      coordinatorHandle: 'term_coord',
      workerHandle: WORKER_HANDLE,
      runsOnNativeWindows: true,
      runsInAntigravity: true
    })
    expect(windowsAgy).toContain('BypassSandbox: true')
    expect(windowsAgy).not.toContain('with escalated permissions')

    const windowsCodex = buildDispatchPreamble({
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      taskSpec: 'Reply with hello',
      coordinatorHandle: 'term_coord',
      workerHandle: WORKER_HANDLE,
      runsOnNativeWindows: true,
      runsInAntigravity: false
    })
    expect(windowsCodex).toContain('with escalated permissions')
    expect(windowsCodex).not.toContain('BypassSandbox')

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
