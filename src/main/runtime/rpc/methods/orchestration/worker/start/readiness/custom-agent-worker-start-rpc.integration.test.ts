import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../../core'
import { ORCHESTRATION_METHODS } from '../../../orchestration'
import { projectAttemptOutcome } from '../../../../../../orchestration/db/attempt-outcome-projection'
import type { PtyLivenessVerdict } from '../../../../../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { resolveDoubaoWorkerAdapterModule } from '../../../../../../../agent-launch/doubao-worker-adapter-module'
import {
  buildAgentStartupPlan
} from '../../../../../../../../shared/agent-launch/startup/tui-agent-startup'
import { resolveAgentStartupPlanInputs } from '../../../../../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  launchDoubaoWorkerTerminalFixture,
  type DoubaoWorkerTerminalFixture
} from './doubao-worker-start-runtime-fixture'
import { coordinatorPaneKey, isStartReceipt } from '../../release/worker-release.test-fixture'

vi.mock('../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report', () => ({
  reportBlockedWorkerStart: vi.fn(async () => {}),
  reportNeverReadyWorkerStart: vi.fn(),
  readWorkerStartScreen: vi.fn(async () => '')
}))

// Form B evidence: the named custom agent is chosen through the production RPC entry, its own
// saved command launches the worker, and the task arrives byte-exact. Evidence stays on disk:
// every case keeps its mkdtemp directory (receipts, received task) and only awaits cleanup.
const cleanups: (() => void | Promise<void>)[] = []
afterEach(
  async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup()
    }
  },
  60_000
)

const FIXTURE_CLI = join(
  __dirname,
  '../../../../../../../../shared/agent-launch/startup/doubao-worker-fixtures/fake-doubao-cli.mjs'
)

type Pane = {
  handle: string
  paneKey: string
  incarnation: string
  ptyId: string
  fixture: DoubaoWorkerTerminalFixture
}

/** The real orchestration.workerStart RPC entry over a real in-memory OrchestrationDb and a real
 *  OrcaRuntimeService, with the terminal-host surface stubbed exactly at the PTY boundary: the
 *  fake host spawns the production doubao adapter from the production plan, built by the
 *  production settings-to-plan resolver from the command the daemon resolved out of the saved
 *  custom agent entry. Everything above that boundary is production code. */
function createCustomAgentRpcEntryFixture(args: {
  session: string
  /** The saved custom agents on this host, as Settings holds them. */
  customTuiAgents: { id: string; name: string; agent: 'doubao'; command: string }[]
}) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-custom-agent-rpc-'))
  const recordDir = join(directory, 'fixture-record')
  mkdirSync(recordDir, { recursive: true })
  const adapterModulePath = resolveDoubaoWorkerAdapterModule()
  expect(adapterModulePath).toBeTruthy()

  const db = new OrchestrationDb(':memory:')
  const runtime = new OrcaRuntimeService()
  runtime.setOrchestrationDb(db)

  let pane: Pane | null = null
  let expectedTask = ''
  let capturedPrefill: string | undefined
  let capturedCli: string | undefined
  let capturedLaunchCommand: string | undefined
  const typedBriefs: { handle: string; body: string }[] = []

  // The host's own Settings: the named custom agents the start may choose from.
  vi.spyOn(runtime, 'getClientSettings').mockImplementation(
    () =>
      ({
        disabledTuiAgents: [],
        customTuiAgents: args.customTuiAgents
      }) as unknown as ReturnType<OrcaRuntimeService['getClientSettings']>
  )
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === 'term_coord'
      ? coordinatorPaneKey
      : pane && handle === pane.handle
        ? pane.paneKey
        : null
  )
  vi.spyOn(runtime, 'getTerminalProcessIncarnation').mockImplementation((handle) =>
    pane && handle === pane.handle ? pane.incarnation : null
  )
  vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation((handle) =>
    pane && handle === pane.handle
      ? // SAFETY: the stub supplies only the authority fields worker start reads.
        ({
          terminalHandle: handle,
          paneKey: pane.paneKey,
          processIncarnation: pane.incarnation,
          hostScope: { kind: 'local', hostId: 'local' }
        } as never)
      : null
  )
  vi.spyOn(runtime, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
  vi.spyOn(runtime, 'showTerminal').mockImplementation(
    // SAFETY: worker start reads only the handle, worktree and status of a shown terminal.
    async (handle) =>
      ({ handle, worktreeId: 'repo::worktree', status: 'running' }) as never
  )
  vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
    // SAFETY: worker start reads only the workspace id.
    { id: 'repo::worktree' } as never
  )
  vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
    cliCommand: 'orca',
    runsOnNativeWindows: false
  })
  vi.spyOn(runtime, 'isTerminalRunningAgent').mockResolvedValue(false)
  vi.spyOn(runtime, 'getExactWorkerProviderSession').mockReturnValue(null)
  vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
  vi.spyOn(runtime, 'getTerminalPtyIdForHandle').mockImplementation((handle) =>
    pane && handle === pane.handle ? pane.ptyId : null
  )
  vi.spyOn(runtime, 'getPtyLivenessVerdict').mockImplementation((ptyId: string): PtyLivenessVerdict | null =>
    pane
      ? pane.fixture.runtime.getPtyLivenessVerdict(ptyId)
      : { status: 'unverifiable', reason: 'no pane in the custom-agent fixture yet' }
  )
  vi.spyOn(runtime, 'readTerminal').mockImplementation(async (handle) => {
    if (!pane || handle !== pane.handle) {
      throw new Error('terminal_handle_stale')
    }
    return {
      handle,
      status: pane.fixture.worker.settledExit() ? 'exited' : 'running',
      tail: [],
      truncated: false,
      nextCursor: '0'
    } as never
  })
  vi.spyOn(runtime, 'closeTerminal').mockImplementation(async (handle) => {
    if (!pane || handle !== pane.handle) {
      throw new Error('terminal_handle_stale')
    }
    return { handle, tabId: 'tab-custom', ptyKilled: true } as never
  })
  vi.spyOn(runtime, 'waitForTerminal').mockImplementation(async (handle, options) => {
    if (!pane || handle !== pane.handle) {
      throw new Error(`terminal handle is not open: ${handle}`)
    }
    return pane.fixture.runtime.waitForTerminal(handle, options)
  })
  vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(async (handle, body) => {
    typedBriefs.push({ handle, body: String(body) })
    return { handle, accepted: true, bytesWritten: String(body).length } as never
  })
  vi.spyOn(runtime, 'createTerminal').mockImplementation(async (_target, options) => {
    // The daemon resolved the named entry and handed its own command to the launch.
    expect(options?.startupAgent).toBe('doubao')
    expect(options?.launchCommand).toBeTruthy()
    capturedLaunchCommand = options?.launchCommand
    expect(options?.startupPrompt).toBe(expectedTask)
    // The production plan resolver builds the launch from that command, exactly as the daemon's
    // own startup path does for a named custom agent.
    const plan = buildAgentStartupPlan({
      ...resolveAgentStartupPlanInputs({
        agent: 'doubao',
        settings: {},
        platform: 'win32',
        isRemote: false,
        shell: undefined,
        launchCommand: options?.launchCommand,
        suppressStartupUpdatePrompt: options?.suppressStartupUpdatePrompt
      }),
      prompt: options?.startupPrompt ?? '',
      workerAdapterModulePath: adapterModulePath
    })
    expect(plan).not.toBeNull()
    expect(plan?.launchCommand).toContain(adapterModulePath)
    capturedPrefill = plan?.env?.ORCA_DOUBAO_PREFILL
    capturedCli = plan?.env?.ORCA_DOUBAO_CLI
    options?.onStartupPromptCarry?.(true)
    const fixture = launchDoubaoWorkerTerminalFixture({
      adapterPath: adapterModulePath as string,
      env: { ...plan?.env, DOUBAO_FIXTURE_DIR: recordDir, DOUBAO_FIXTURE_SESSION: args.session },
      cwd: directory,
      recordDir
    })
    pane = {
      handle: fixture.handle,
      paneKey: 'tab_custom:rpc-entry',
      incarnation: fixture.incarnationId,
      ptyId: fixture.ptyId,
      fixture
    }
    cleanups.push(() => fixture.dispose())
    return {
      handle: fixture.handle,
      worktreeId: 'repo::worktree',
      title: 'worker-custom',
      paneKey: pane.paneKey,
      ptyId: pane.ptyId,
      incarnation: pane.incarnation
    } as never
  })

  const ctx: RpcContext = { runtime }
  const call = async (name: string, params: Record<string, unknown>) => {
    const method = eraseRpcMethods(ORCHESTRATION_METHODS).find(
      (candidate) => candidate.name === name
    )
    if (!method || isStreamingMethod(method)) {
      throw new Error(`Method not found: ${name}`)
    }
    const parsed = method.params ? method.params.parse(params) : undefined
    return method.handler(parsed, ctx)
  }

  async function startWorker(params: {
    spec: string
    customAgent?: string
    timeoutMs?: number
  }): Promise<{ taskId: string; dispatchId: string; receipt: { state: string; [key: string]: unknown } }> {
    expectedTask = params.spec
    const result: unknown = await call('orchestration.workerStart', {
      spec: params.spec,
      from: 'term_coord',
      ...(params.customAgent ? { customAgent: params.customAgent } : {}),
      ...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs })
    })
    if (!isStartReceipt(result)) {
      throw new Error(`worker start returned no receipt: ${JSON.stringify(result)}`)
    }
    const taskId = db.getDispatchContextById(result.dispatchId)?.task_id
    expect(taskId).toBeTruthy()
    return { taskId: taskId as string, dispatchId: result.dispatchId, receipt: result }
  }

  const requirePane = (): Pane => {
    expect(pane).not.toBeNull()
    return pane as Pane
  }

  return {
    db,
    runtime,
    call,
    startWorker,
    requirePane,
    typedBriefs,
    recordDir,
    capturedPrefill: () => capturedPrefill,
    capturedCli: () => capturedCli,
    capturedLaunchCommand: () => capturedLaunchCommand
  }
}

describe('a named custom agent dispatched through the real orchestration.workerStart RPC entry', () => {
  it(
    'starts a managed worker with the saved entry\'s own command and carries the task byte-exact',
    async () => {
      // The command lives in the saved entry, exactly as Settings holds it.
      const savedCommand = `node "${FIXTURE_CLI}" --mode hang`
      const entry = {
        id: 'wrapper-doubao',
        name: '形态B wrapper',
        agent: 'doubao' as const,
        command: savedCommand
      }
      const fx = createCustomAgentRpcEntryFixture({
        session: 'custom-agent-form-b',
        customTuiAgents: [entry]
      })
      // Quotes, a newline, CRLF and surrounding spaces are part of the task.
      const taskSpec = '  形态B "quoted" task\r\nsecond line 🚀  '
      const started = await fx.startWorker({
        spec: taskSpec,
        customAgent: entry.id,
        timeoutMs: 90_000
      })
      const pane = fx.requirePane()

      // The launch used the saved entry's command, not the base agent's Settings command.
      expect(fx.capturedLaunchCommand()).toBe(entry.command)
      expect(fx.capturedCli()).toBe(entry.command)
      expect(started.receipt).toMatchObject({ state: 'ready' })
      expect(fx.db.getWorkerDispatch(started.dispatchId)).toMatchObject({
        state: 'ready',
        stage: 'input_accepted'
      })
      expect(
        fx.db.isDispatchProcessCurrent({
          dispatchId: started.dispatchId,
          paneKey: pane.paneKey,
          processIncarnation: pane.incarnation
        })
      ).toBe(true)
      expect(
        fx.db.getAttemptObservationFacts(started.dispatchId).some(
          (fact) => fact.facet === 'liveness' && fact.payload.status === 'live'
        )
      ).toBe(true)
      // Input fidelity: the task reached the really-spawned worker byte-for-byte.
      expect(fx.capturedPrefill()).toBe(taskSpec)
      await vi.waitFor(
        () => expect(pane.fixture.worker.stdoutText()).toContain('DOUBAO_WORKER_READY'),
        { timeout: 30_000, interval: 250 }
      )
    },
    120_000
  )

  it(
    'names the entry by its display name as well as by id',
    async () => {
      const savedCommand = `node "${FIXTURE_CLI}" --mode hang`
      const entry = {
        id: 'wrapper-doubao',
        name: '形态B wrapper',
        agent: 'doubao' as const,
        command: savedCommand
      }
      const fx = createCustomAgentRpcEntryFixture({
        session: 'custom-agent-by-name',
        customTuiAgents: [entry]
      })
      const started = await fx.startWorker({
        spec: 'name selector task',
        customAgent: entry.name,
        timeoutMs: 90_000
      })
      expect(fx.capturedLaunchCommand()).toBe(entry.command)
      expect(started.receipt).toMatchObject({ state: 'ready' })
    },
    120_000
  )

  it(
    'delivers the task bytes to the really-spawned child and never reads a failure as success',
    async () => {
      const savedCommand = `node "${FIXTURE_CLI}" --mode fail`
      const entry = {
        id: 'wrapper-doubao',
        name: '形态B wrapper',
        agent: 'doubao' as const,
        command: savedCommand
      }
      const fx = createCustomAgentRpcEntryFixture({
        session: 'custom-agent-form-b-bytes',
        customTuiAgents: [entry]
      })
      // Quotes, a CRLF newline, a second line and surrounding spaces are all part of the task.
      const taskSpec = '  形态B "quoted" task\r\nsecond line 🚀  '
      const started = await fx.startWorker({
        spec: taskSpec,
        customAgent: entry.id,
        timeoutMs: 90_000
      })
      const pane = fx.requirePane()
      // The task rode the launch; the CLI read it from stdin as raw bytes.
      await vi.waitFor(
        () => expect(pane.fixture.worker.stdoutText()).toContain('DOUBAO_WORKER_READY'),
        { timeout: 30_000, interval: 250 }
      )
      await vi.waitFor(() => expect(pane.fixture.worker.settledExit()).not.toBeNull(), {
        timeout: 30_000,
        interval: 250
      })
      // Byte-for-byte: leading spaces, the quotes, the CRLF and the trailing spaces survive.
      expect(readFileSync(join(fx.recordDir, 'received-task.txt'))).toEqual(
        Buffer.from(taskSpec, 'utf8')
      )
      // The CLI exited with its visible-failure code; the dispatch must not read as success.
      const exit = await pane.fixture.worker.exited
      expect(exit.code).toBe(3)
      // The carried-exit watcher records the stopped process-turn fact from its own poll, so it
      // can land just after the child's exit resolves.
      await vi.waitFor(
        () =>
          expect(
            fx.db.getAttemptObservationFacts(started.dispatchId).some(
              (fact) =>
                fact.facet === 'process_turn' &&
                fact.payload.process === 'stopped' &&
                fact.payload.turn === 'finished'
            )
          ).toBe(true),
        { timeout: 10_000, interval: 250 }
      )
      const facts = fx.db.getAttemptObservationFacts(started.dispatchId)
      expect(
        projectAttemptOutcome({
          dispatchId: started.dispatchId,
          taskId: started.taskId,
          facts,
          authorityNow: { home: Date.now() }
        }).outcome
      ).not.toBe('succeeded')
    },
    120_000
  )

  it(
    'refuses an unknown custom agent before anything is created',
    async () => {
      const fx = createCustomAgentRpcEntryFixture({
        session: 'custom-agent-unknown',
        customTuiAgents: [
          {
            id: 'wrapper-doubao',
            name: '形态B wrapper',
            agent: 'doubao',
            command: `node "${FIXTURE_CLI}" --mode hang`
          }
        ]
      })
      await expect(
        fx.startWorker({ spec: 'unknown selector task', customAgent: 'not-configured' })
      ).rejects.toThrow(/No custom agent named "not-configured"/)
      // Nothing was created: no dispatch context, no terminal, no typed brief.
      expect(fx.db.hasAnyDispatchContexts()).toBe(false)
      expect(fx.typedBriefs).toHaveLength(0)
    },
    60_000
  )
})
