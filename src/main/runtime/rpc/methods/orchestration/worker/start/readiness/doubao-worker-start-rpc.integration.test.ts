import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../../core'
import { ORCHESTRATION_METHODS } from '../../../orchestration'
import { projectAttemptOutcome } from '../../../../../../orchestration/db/attempt-outcome-projection'
import type { AttemptOutcomeProjection } from '../../../../../../orchestration/db/attempt-observation-types'
import { WORKER_AWAITING_AGENT_STAGE } from '../../../../../../orchestration/db/worker-dispatch/worker-awaiting-agent-stage'
import { resolveDoubaoWorkerAdapterModule } from '../../../../../../../agent-launch/doubao-worker-adapter-module'
import {
  agentPromptRidesLaunchCommand,
  buildAgentStartupPlan
} from '../../../../../../../../shared/agent-launch/startup/tui-agent-startup'
import { resolveAgentStartupPlanInputs } from '../../../../../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import {
  launchDoubaoWorkerTerminalFixture,
  type DoubaoWorkerTerminalFixture
} from './doubao-worker-start-runtime-fixture'
import { coordinatorPaneKey, isStartReceipt } from '../../release/worker-release.test-fixture'
import { captureWorkerResumeSession } from '../../follow-up/worker-resume-session-capture'
import { orchestrationTimestampToMs } from '../../output/worker-output'

vi.mock('../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report', () => ({
  reportBlockedWorkerStart: vi.fn(async () => {}),
  reportNeverReadyWorkerStart: vi.fn(),
  readWorkerStartScreen: vi.fn(async () => '')
}))

// Evidence stays on disk: every case keeps its mkdtemp directory (receipts, received task,
// adapter pid records) and only awaits process cleanup and closes the DB. No rmSync here.
const cleanups: (() => void | Promise<void>)[] = []
afterEach(
  async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup()
    }
    vi.unstubAllEnvs()
  },
  60_000
)

const FIXTURE_CLI = join(
  __dirname,
  '../../../../../../../../shared/agent-launch/startup/doubao-worker-fixtures/fake-doubao-cli.mjs'
)

type DoubaoPane = {
  handle: string
  paneKey: string
  incarnation: string
  ptyId: string
  fixture: DoubaoWorkerTerminalFixture
}

/** The real orchestration.workerStart RPC entry over a real in-memory OrchestrationDb and a real
 *  OrcaRuntimeService, whose terminal-host surface is stubbed exactly at the PTY boundary: the
 *  fake host spawns the production doubao adapter per the production plan recipe (the plan the
 *  daemon would build from the startup prompt the executor passes) and really spawns the fake
 *  CLI under it. Everything above that boundary — placement, readiness wait, authority bind,
 *  preamble delivery, settlement, dispatch projection, RPC abandon — is production code. */
function createDoubaoRpcEntryFixture(args: {
  session: string
  mode: 'hang' | 'fail'
  /** Form A: persisted Settings the real plan resolver must consume (no hardcoded cmdOverrides). */
  persistedSettings?: Parameters<typeof resolveAgentStartupPlanInputs>[0]['settings']
}) {
  const evidence = resolve(__dirname, '../../../../../../../../../tmp-evidence', 'doubao-worker-rpc')
  mkdirSync(evidence, { recursive: true })
  const directory = mkdtempSync(join(evidence, 'case-'))
  vi.stubEnv('TMPDIR', directory)
  vi.stubEnv('TEMP', directory)
  vi.stubEnv('TMP', directory)
  const recordDir = join(directory, 'fixture-record')
  mkdirSync(recordDir, { recursive: true })
  const adapterModulePath = resolveDoubaoWorkerAdapterModule()
  expect(adapterModulePath).toBeTruthy()

  const db = new OrchestrationDb(':memory:')
  const runtime = new OrcaRuntimeService()
  runtime.setOrchestrationDb(db)

  let pane: DoubaoPane | null = null
  let expectedTask = ''
  let capturedPrefill: string | undefined
  let capturedCli: string | undefined
  const typedBriefs: { handle: string; body: string }[] = []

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
      (pane && handle === pane.handle
        ? { handle, worktreeId: 'repo::worktree', status: 'running' }
        : { handle, worktreeId: 'repo::worktree', status: 'running' }) as never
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
  // The carried-launch readiness probe asks the host whether the launched one-shot is live,
  // exited or unknowable; the fake host answers from the fixture it spawned.
  vi.spyOn(runtime, 'getPtyLivenessVerdict').mockImplementation((ptyId: string) =>
    pane
      ? pane.fixture.runtime.getPtyLivenessVerdict(ptyId)
      : { status: 'unverifiable', reason: 'no pane in the rpc-entry fixture yet' }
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
    return { handle, tabId: 'tab-doubao', ptyKilled: true } as never
  })
  vi.spyOn(runtime, 'waitForTerminal').mockImplementation(async (handle, options) => {
    if (!pane || handle !== pane.handle) {
      throw new Error(`terminal handle is not open: ${handle}`)
    }
    // The production wait semantics run for real inside the fixture (real quiescence window,
    // real exit watching); only the PTY transport beneath it is fake.
    return pane.fixture.runtime.waitForTerminal(handle, options)
  })
  // The typed post-ready brief: recorded at the host boundary. The real daemon applies its
  // brief guard inside its own send implementation; the fake host records and accepts instead.
  vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(async (handle, body) => {
    typedBriefs.push({ handle, body: String(body) })
    return { handle, accepted: true, bytesWritten: String(body).length } as never
  })
  vi.spyOn(runtime, 'createTerminal').mockImplementation(async (_target, options) => {
    expect(options?.startupAgent).toBe('doubao')
    // The task must ride the launch command: the production executor offered it as startupPrompt
    // and the fake host builds the very plan the daemon host would from that exact text.
    expect(options?.startupPrompt).toBe(expectedTask)
    expect(agentPromptRidesLaunchCommand('doubao')).toBe(true)
    // Two paths share this host boundary: the default path keeps the pre-run5 recipe verbatim;
    // form A feeds persisted Settings through the real settings-to-plan resolver, so the command
    // under test is the one a user configured in Settings, not a value hardcoded here.
    const plan = args.persistedSettings
      ? buildAgentStartupPlan({
          ...resolveAgentStartupPlanInputs({
            agent: 'doubao',
            settings: args.persistedSettings,
            platform: 'win32',
            isRemote: false,
            shell: undefined,
            suppressStartupUpdatePrompt: options?.suppressStartupUpdatePrompt
          }),
          prompt: options?.startupPrompt ?? '',
          workerAdapterModulePath: adapterModulePath
        })
      : buildAgentStartupPlan({
          agent: 'doubao',
          prompt: options?.startupPrompt ?? '',
          cmdOverrides: { doubao: `node "${FIXTURE_CLI}" --mode ${args.mode}` },
          platform: 'win32',
          workerAdapterModulePath: adapterModulePath,
          suppressStartupUpdatePrompt: options?.suppressStartupUpdatePrompt
        })
    expect(plan).not.toBeNull()
    expect(plan?.launchCommand).toContain(adapterModulePath)
    capturedPrefill = plan?.env?.ORCA_DOUBAO_PREFILL
    capturedCli = plan?.env?.ORCA_DOUBAO_CLI
    // The host reports the prompt as carried by the launch; no typed preamble is needed.
    options?.onStartupPromptCarry?.(true)
    const fixtureHandle = `term_doubao_rpc_${process.pid}_${Math.floor(performance.now())}`
    const fixturePaneKey = 'tab_doubao:rpc-entry'
    const fixture = launchDoubaoWorkerTerminalFixture({
      adapterPath: adapterModulePath as string,
      env: {
        ...plan?.env,
        ...options?.startupEnv,
        ORCA_TERMINAL_HANDLE: fixtureHandle,
        ORCA_PANE_KEY: fixturePaneKey,
        // Do not enable completion here: it would invoke the installed CLI. Only the fictional
        // launch binding is forwarded; report transport has its own offline fixture.
        ORCA_ORCHESTRATION_DISPATCH_ID: options?.orchestrationReportEnv?.ORCA_ORCHESTRATION_DISPATCH_ID ?? '',
        TEMP: directory,
        DOUBAO_FIXTURE_DIR: recordDir,
        DOUBAO_FIXTURE_SESSION: args.session
      },
      cwd: directory,
      recordDir,
      handle: fixtureHandle
    })
    expect(fixture.handle).toBe(fixtureHandle)
    pane = {
      handle: fixture.handle,
      paneKey: fixturePaneKey,
      incarnation: fixture.incarnationId,
      ptyId: fixture.ptyId,
      fixture
    }
    cleanups.push(() => fixture.dispose())
    return {
      handle: fixture.handle,
      worktreeId: 'repo::worktree',
      title: 'worker-doubao',
      paneKey: pane.paneKey,
      ptyId: fixture.ptyId,
      incarnationId: fixture.incarnationId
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

  async function startWorker(params: { spec: string; timeoutMs?: number }): Promise<{
    taskId: string
    dispatchId: string
    receipt: { dispatchId: string; state: string; [key: string]: unknown }
  }> {
    expectedTask = params.spec
    const result: unknown = await call('orchestration.workerStart', {
      spec: params.spec,
      from: 'term_coord',
      agent: 'doubao',
      ...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs })
    })
    if (!isStartReceipt(result)) {
      throw new Error(`worker start returned no receipt: ${JSON.stringify(result)}`)
    }
    const taskId = db.getDispatchContextById(result.dispatchId)?.task_id
    expect(taskId).toBeTruthy()
    return { taskId: taskId as string, dispatchId: result.dispatchId, receipt: result }
  }

  const requirePane = (): DoubaoPane => {
    expect(pane).not.toBeNull()
    return pane as DoubaoPane
  }

  return {
    db,
    runtime,
    call,
    startWorker,
    requirePane,
    typedBriefs,
    recordDir,
    directory,
    capturedPrefill: () => capturedPrefill,
    capturedCli: () => capturedCli,
    followUp: async (dispatchId: string, spec: string) => {
      expectedTask = spec
      return call('orchestration.send', {
        from: 'term_coord', to: `dispatch:${dispatchId}`, subject: 'Fictional next task', body: spec
      })
    }
  }
}

describe('doubao worker start through the real orchestration.workerStart RPC entry', () => {
  it('inherits a session captured during release even when the resumed process emits no session event', async () => {
    const settings = { agentCmdOverrides: { doubao: 'fixture command replaced before launch' } }
    const resumed = createDoubaoRpcEntryFixture({
      session: 'fixture-late-session', mode: 'fail', persistedSettings: settings
    })
    const silentCli = join(resumed.directory, 'silent-cli.mjs')
    writeFileSync(silentCli, "process.stdin.resume(); process.stdin.on('end', () => process.exit(3))\n")
    settings.agentCmdOverrides.doubao = `node "${silentCli}"`
    const run = resumed.db.createRun({
      objective: 'Fictional late capture', coordinatorHandle: 'term_coord', coordinatorPaneKey
    })
    const { dispatch } = resumed.db.createStartingWorkerDispatch({
      creator: { kind: 'system' }, maxDepth: 10, taskRunId: run.id,
      taskSpec: 'Earlier fictional work', startOptions: { agent: 'doubao' }
    })
    resumed.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id, handle: 'term_late_fixture', paneKey: 'tab_late:fixture',
      processIncarnation: 'fixture-late-incarnation', worktreeId: 'repo::worktree',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      effects: [], setupState: 'not_applicable', terminalOwnership: 'created'
    })
    resumed.db.failWorkerStart(dispatch.id, 'dispatch_input', 'Fictional prior exit')
    resumed.db.requestWorkerTerminalRelease(dispatch.id)
    const source = resumed.db.getWorkerTerminalResourceByOwner(dispatch.id)!
    expect(source.resume_session).toBeNull()
    vi.mocked(resumed.runtime.showManagedTerminalWorkspace).mockImplementationOnce(async () => {
      const receiptDir = join(resumed.directory, 'orca-doubao-adapter-session')
      mkdirSync(receiptDir, { recursive: true })
      const startedAt = Math.max(Date.now(), orchestrationTimestampToMs(dispatch.created_at))
      writeFileSync(join(receiptDir, '0123456789abcdef.json'),
        JSON.stringify({ nonce: '0123456789abcdef', terminalHandle: source.terminal_handle, paneKey: source.pane_key,
          dispatchId: dispatch.id, sessionId: 'fixture-late-session', startedAt, capturedAt: startedAt }))
      writeFileSync(join(receiptDir, `${Buffer.from(source.terminal_handle).toString('base64url')}.json`),
        JSON.stringify({ nonce: '0123456789abcdef' }))
      captureWorkerResumeSession(resumed.runtime, resumed.db, source,
        orchestrationTimestampToMs(dispatch.created_at))
      resumed.db.settleWorkerTerminalRelease(source.id, dispatch.id)
      return { id: 'repo::worktree' } as never
    })
    const receipt = await resumed.followUp(dispatch.id, '  fictional next task\r\n🚀  ')
    expect(receipt).toMatchObject({ delivery: 'reopened', followUpOf: dispatch.id, state: 'ready' })
    expect((await resumed.requirePane().fixture.worker.exited).code).toBe(3)
    const successor = resumed.db.db.prepare('SELECT id FROM dispatch_contexts WHERE follow_up_of_dispatch_id = ?')
      .get(dispatch.id) as { id: string }
    expect(JSON.parse(resumed.db.getWorkerTerminalResourceByOwner(successor.id)!.resume_session!))
      .toMatchObject({ agent: 'doubao', providerSession: { key: 'session_id', id: 'fixture-late-session' } })
  }, 120_000)

  it('captures the adapter session receipt before worker-stop closes the pane', async () => {
    const fx = createDoubaoRpcEntryFixture({ session: 'fixture-stop-session', mode: 'hang' })
    const started = await fx.startWorker({ spec: 'fictional stop-session capture', timeoutMs: 90_000 })
    const resource = fx.db.getWorkerTerminalResourceByOwner(started.dispatchId)!

    // Startup may or may not have captured the session already. Wait for the real receipt,
    // then clear persisted state so only stop-time capture can satisfy the assertion.
    const receiptPath = join(
      fx.directory,
      'orca-doubao-adapter-session',
      `${Buffer.from(fx.requirePane().handle).toString('base64url')}.json`
    )
    const deadline = Date.now() + 20_000
    while (!existsSync(receiptPath) && Date.now() < deadline) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 25))
    }
    expect(existsSync(receiptPath)).toBe(true)
    fx.db.db.prepare('UPDATE worker_terminal_resources SET resume_session = NULL WHERE id = ?')
      .run(resource.id)
    expect(fx.db.getWorkerTerminalResource(resource.id)!.resume_session).toBeNull()
    vi.mocked(fx.runtime.closeTerminal).mockImplementationOnce(async (handle) => {
      expect(JSON.parse(fx.db.getWorkerTerminalResource(resource.id)!.resume_session!))
        .toMatchObject({ agent: 'doubao', providerSession: { key: 'session_id', id: 'fixture-stop-session' } })
      return { handle, tabId: 'tab-doubao', ptyKilled: true } as never
    })

    const stopped = await fx.call('orchestration.workerStop', { dispatch: started.dispatchId })
    expect(stopped).toMatchObject({ dispatchId: started.dispatchId, state: 'stopped' })
    expect(JSON.parse(fx.db.getWorkerTerminalResource(resource.id)!.resume_session!))
      .toMatchObject({ agent: 'doubao', providerSession: { key: 'session_id', id: 'fixture-stop-session' } })
  }, 120_000)

  it('retains the adapter session when worker-release proves a missing pane has exited', async () => {
    const fx = createDoubaoRpcEntryFixture({ session: 'fixture-release-session', mode: 'fail' })
    const started = await fx.startWorker({ spec: 'fictional exited-session capture', timeoutMs: 90_000 })
    const pane = fx.requirePane()
    expect(await pane.fixture.worker.exited).toMatchObject({ code: 3 })
    const resource = fx.db.getWorkerTerminalResourceByOwner(started.dispatchId)!
    const receiptPath = join(
      fx.directory,
      'orca-doubao-adapter-session',
      `${Buffer.from(pane.handle).toString('base64url')}.json`
    )
    expect(existsSync(receiptPath)).toBe(true)
    expect(fx.db.settleWorkerReport({
      dispatchId: started.dispatchId,
      taskId: started.taskId,
      outcome: 'failed',
      result: 'Fictional worker failure'
    }).action).toBe('settled')
    // Model a receipt that arrived after startup polling stopped, while the pane was closing.
    fx.db.db.prepare('UPDATE worker_terminal_resources SET resume_session = NULL WHERE id = ?')
      .run(resource.id)
    vi.mocked(fx.runtime.showTerminal).mockRejectedValue(new Error('terminal_handle_stale'))
    vi.spyOn(fx.runtime, 'resolveTerminalHandleByProcessIncarnation').mockReturnValue(null)
    vi.spyOn(fx.runtime, 'inspectTerminalProcessIncarnationLiveness').mockImplementation(
      async (incarnation) => incarnation === pane.incarnation ? 'exited' : 'unverifiable'
    )

    const released = await fx.call('orchestration.workerRelease', { dispatch: started.dispatchId })
    expect(released).toMatchObject({ dispatchId: started.dispatchId, state: 'released', processAction: 'none' })
    expect(JSON.parse(fx.db.getWorkerTerminalResource(resource.id)!.resume_session!)).toMatchObject({
      agent: 'doubao', providerSession: { key: 'session_id', id: 'fixture-release-session' }
    })
  }, 120_000)

  it('reopens a closed Doubao conversation through normal task-carry startup without earlier work', async () => {
    const fx = createDoubaoRpcEntryFixture({ session: 'fixture-saved-conversation', mode: 'fail' })
    const run = fx.db.createRun({
      objective: 'Fictional resume', coordinatorHandle: 'term_coord', coordinatorPaneKey
    })
    const { dispatch } = fx.db.createStartingWorkerDispatch({
      creator: { kind: 'system' }, maxDepth: 10,
      taskRunId: run.id, taskSpec: 'Earlier fictional work must not enter the next prompt',
      startOptions: { agent: 'doubao' }
    })
    fx.db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id, handle: 'term_closed_fixture', paneKey: 'tab_closed:fixture',
      processIncarnation: 'fixture-closed-incarnation', worktreeId: 'repo::worktree',
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      effects: [], setupState: 'not_applicable', terminalOwnership: 'created'
    })
    const resource = fx.db.getWorkerTerminalResourceByOwner(dispatch.id)!
    const saved = JSON.stringify({
      agent: 'doubao', providerSession: { key: 'session_id', id: 'fixture-saved-conversation' },
      connectionId: null
    })
    fx.db.db.prepare('UPDATE worker_terminal_resources SET resume_session = ? WHERE id = ?')
      .run(saved, resource.id)
    fx.db.failWorkerStart(dispatch.id, 'dispatch_input', 'Fictional prior exit')
    fx.db.requestWorkerTerminalRelease(dispatch.id)
    fx.db.settleWorkerTerminalRelease(resource.id, dispatch.id)
    const nextTask = '  下一项任务 "quoted" `literal` $notExpanded\r\nkeep whitespace 🚀  '
    const receipt = await fx.followUp(dispatch.id, nextTask)
    expect(receipt).toMatchObject({ delivery: 'reopened', followUpOf: dispatch.id, state: 'ready' })
    const exit = await fx.requirePane().fixture.worker.exited
    expect(exit.code).toBe(3)
    expect(JSON.parse(readFileSync(join(fx.recordDir, 'received-meta.json'), 'utf8')).argv)
      .toEqual(['--mode', 'fail', '--resume', 'fixture-saved-conversation', '-p', '-'])
    expect(readFileSync(join(fx.recordDir, 'received-task.txt'))).toEqual(Buffer.from(nextTask))
    expect(fx.typedBriefs).toEqual([])
    const successor = fx.db.db.prepare('SELECT id FROM dispatch_contexts WHERE follow_up_of_dispatch_id = ?')
      .get(dispatch.id) as { id: string }
    expect(fx.db.getWorkerTerminalResourceByOwner(successor.id)?.resume_session).toBe(saved)
  }, 120_000)

  it(
    'carries the task on the launch, hands over a ready start, binds authority and records the liveness fact',
    async () => {
      // CRLF and non-ASCII bytes are part of the task: env-carrier delivery must be verbatim.
      const taskSpec = '修复 doubao 派发链路\r\nline two 🚀 tail'
      const fx = createDoubaoRpcEntryFixture({ session: 'rpc-entry-ready', mode: 'hang' })
      const started = await fx.startWorker({ spec: taskSpec, timeoutMs: 90_000 })
      const pane = fx.requirePane()

      expect(started.receipt).toMatchObject({ state: 'ready' })
      // The production hand-over bound the terminal authority to this dispatch.
      expect(
        fx.db.isDispatchProcessCurrent({
          dispatchId: started.dispatchId,
          paneKey: pane.paneKey,
          processIncarnation: pane.incarnation
        })
      ).toBe(true)
      // markWorkerDispatchReady records the accepted input stage on the RPC hand-over path.
      expect(fx.db.getWorkerDispatch(started.dispatchId)).toMatchObject({
        state: 'ready',
        stage: 'input_accepted'
      })
      // The readiness event recorded the production liveness fact for this pane's PTY.
      const facts = fx.db.getAttemptObservationFacts(started.dispatchId)
      expect(
        facts.some(
          (fact) =>
            fact.facet === 'liveness' &&
            fact.payload.status === 'live' &&
            fact.payload.ptyIds[0] === pane.ptyId
        )
      ).toBe(true)
      // The carrier lane types no preamble: the task rode the launch, so the only brief the
      // pane boundary sees is the launch itself (capturedPrefill asserted below).
      expect(fx.capturedPrefill()).toBe(taskSpec)
      await vi.waitFor(
        () => expect(pane.fixture.worker.stdoutText()).toContain('DOUBAO_WORKER_READY'),
        { timeout: 30_000, interval: 250 }
      )
      // The real CLI's stderr session event must become durable worker lineage via the production
      // workerStart path, not a fixture-specific session file or a hook/status mock.
      await vi.waitFor(
        () => {
          const resource = fx.db.getWorkerTerminalResourceByOwner(started.dispatchId)
          expect(resource?.resume_session).toBeTruthy()
          expect(JSON.parse(resource!.resume_session!)).toMatchObject({
            agent: 'doubao',
            providerSession: { key: 'session_id', id: 'rpc-entry-ready' }
          })
        },
        { timeout: 10_000, interval: 100 }
      )
      // The worker's process is still live after the hand-over, and nothing was typed after it:
      // the task already rode the launch, so no typed brief exists.
      expect(pane.fixture.worker.settledExit()).toBeNull()
      expect(fx.typedBriefs).toHaveLength(0)
    },
    120_000
  )

  it(
    'hands over a one-shot that exits after delivering its task and projects finished_unverified',
    async () => {
      const fx = createDoubaoRpcEntryFixture({ session: 'rpc-entry-fail', mode: 'fail' })
      const started = await fx.startWorker({ spec: 'state rpc fail task', timeoutMs: 60_000 })

      // Carrier semantics: the one-shot delivered the task (the launch) and then exited — that
      // is a handed-over start whose outcome is finished-unverified, not a failed start.
      expect(started.receipt.state).toBe('ready')
      expect(fx.db.getWorkerDispatch(started.dispatchId)).toMatchObject({ state: 'ready' })
      // The exit lands around the first probe; wait for the stopped process-turn fact, then
      // check the production projection reads it as finished-unverified.
      let facts = fx.db.getAttemptObservationFacts(started.dispatchId)
      await vi.waitFor(
        () => {
          facts = fx.db.getAttemptObservationFacts(started.dispatchId)
          expect(
            facts.some(
              (fact) =>
                fact.facet === 'process_turn' &&
                fact.payload.process === 'stopped' &&
                fact.payload.turn === 'finished'
            )
          ).toBe(true)
        },
        { timeout: 30_000, interval: 250 }
      )
      const projection: AttemptOutcomeProjection = projectAttemptOutcome({
        dispatchId: started.dispatchId,
        taskId: started.taskId,
        facts,
        authorityNow: { home: Date.now() }
      })
      expect(projection.outcome).toBe('finished_unverified')
      // The brief was never typed into the pane: the task rode the launch, and the process really
      // exited with the fake CLI's visible-failure code.
      expect(fx.typedBriefs).toHaveLength(0)
      const exit = await fx.requirePane().fixture.worker.exited
      expect(exit.code).toBe(3)
      // The real child read the task from stdin as raw bytes, byte-exact (CRLF/unicode preserved).
      expect(readFileSync(join(fx.recordDir, 'received-task.txt'))).toEqual(
        Buffer.from('state rpc fail task', 'utf8')
      )
    },
    120_000
  )

  it(
    'returns the background receipt when the first budget expires and hands over from the background wait',
    async () => {
      const fx = createDoubaoRpcEntryFixture({ session: 'rpc-entry-background', mode: 'hang' })
      const started = await fx.startWorker({ spec: 'state rpc background task', timeoutMs: 400 })
      const pane = fx.requirePane()

      expect(started.receipt).toMatchObject({
        state: 'starting',
        stage: WORKER_AWAITING_AGENT_STAGE
      })
      // The real background wait continues in-process and hands over when readiness lands.
      await vi.waitFor(
        () =>
          expect(fx.db.getWorkerDispatch(started.dispatchId)).toMatchObject({
            state: 'ready',
            stage: 'input_accepted'
          }),
        { timeout: 60_000, interval: 500 }
      )
      const facts = fx.db.getAttemptObservationFacts(started.dispatchId)
      expect(facts.some((fact) => fact.facet === 'liveness' && fact.payload.status === 'live')).toBe(
        true
      )
      expect(fx.typedBriefs).toHaveLength(0)
      expect(pane.fixture.worker.settledExit()).toBeNull()
    },
    120_000
  )

  it(
    'a real RPC abandon cancels the background wait: no hand-over, no typed brief, dispatch abandoned',
    async () => {
      const fx = createDoubaoRpcEntryFixture({ session: 'rpc-entry-abandon', mode: 'hang' })
      const started = await fx.startWorker({ spec: 'state rpc abandon task', timeoutMs: 400 })
      expect(started.receipt).toMatchObject({
        state: 'starting',
        stage: WORKER_AWAITING_AGENT_STAGE
      })

      const abandoned: unknown = await fx.call('orchestration.workerAbandon', {
        dispatch: started.dispatchId
      })
      expect(abandoned).toMatchObject({ state: 'abandoned' })
      await vi.waitFor(
        () =>
          expect(fx.db.getWorkerDispatch(started.dispatchId)).toMatchObject({ state: 'abandoned' })
      )
      // The late readiness must not hand over: no typed brief ever reached the pane.
      expect(fx.typedBriefs).toHaveLength(0)
      expect(
        fx.db
          .getAttemptObservationFacts(started.dispatchId)
          .some((fact) => fact.facet === 'liveness')
      ).toBe(false)
    },
    120_000
  )

  it(
    'form A: a persisted agentCmdOverrides[doubao] wrapper is consumed by the real settings-to-plan resolver and carries the task through workerStart',
    async () => {
      // Form A = the user configured a custom command for the base doubao agent in Settings.
      // The command is the fake CLI itself; no cmdOverrides is hardcoded on this path — the
      // production resolveAgentStartupPlanInputs must read it out of the supplied settings.
      const configuredCommand = `node "${FIXTURE_CLI}" --mode hang`
      const taskSpec = '形态A 持久化设置派发\r\nline two 🚀 tail'
      const fx = createDoubaoRpcEntryFixture({
        session: 'rpc-entry-form-a',
        mode: 'hang',
        persistedSettings: { agentCmdOverrides: { doubao: configuredCommand } }
      })
      const started = await fx.startWorker({ spec: taskSpec, timeoutMs: 90_000 })
      const pane = fx.requirePane()

      // Proof the persisted setting — not a test-side constant — reached the plan: the adapter's
      // CLI carrier env equals the exact command the user would have typed into Settings.
      expect(fx.capturedCli()).toBe(configuredCommand)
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
      // The task bytes reach the really-spawned fake CLI through the env-carrier, verbatim.
      expect(fx.capturedPrefill()).toBe(taskSpec)
      await vi.waitFor(
        () => expect(pane.fixture.worker.stdoutText()).toContain('DOUBAO_WORKER_READY'),
        { timeout: 30_000, interval: 250 }
      )
    },
    120_000
  )
})
