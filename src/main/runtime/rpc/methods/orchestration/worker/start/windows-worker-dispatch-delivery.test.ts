import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentLaunchModeReceipt } from '../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import {
  buildAgentStartupPlan,
  type AgentStartupPlan
} from '../../../../../../../shared/agent-launch/startup/tui-agent-startup'
import { planStartupWithPromptCandidate } from '../../../../../../../shared/agent-launch/startup/startup-line-prompt-carry'
import { tokenizeStartupCommand } from '../../../../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import * as appEnvironment from '../../../../../../../shared/app-lifecycle/app-environment'
import { buildWindowsDispatchBriefPointer } from '../../../../../../../shared/orchestration/workers/dispatch-brief-pointer'
import { ORCA_DISPATCH_PROMPT_LEAD_LINE } from '../../../../../../../shared/orchestration/workers/orca-dispatch-status-prompt'
import { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { buildDispatchPreamble } from '../../../../../orchestration/workers/launch/worker-dispatch-preamble'
import { createWorkerLaunchReceipt } from './launch/worker-launch-preferences'
import { resolveWindowsWorkerStartupPrompt } from './launch/windows-worker-startup-prompt'
import { createCarriedWorkerReadiness } from './readiness/carried-worker-readiness'
import { deliverWorkerDispatchPreamble } from './readiness/deliver-worker-dispatch-preamble'
import { handOverWhenReady } from './readiness/placed-worker-readiness'
import { deliverAndSettleWorkerStartReadiness } from './readiness/worker-start-readiness-settlement'
import { cancelWorkerStartWait } from './readiness/worker-start-waits'
import { EXISTING_WORKTREE_SETUP } from './placement/worker-start-agent-placement'
import type { WorkerEffect } from './placement/worker-placement-topology'

const FIXED_TEST_TIME_MS = 1_767_225_600_000

const DISPATCH_ID = 'ctx_7a1e3c9b4d2f'
const EXPECTED_POINTER =
  'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca orchestration brief --dispatch ctx_7a1e3c9b4d2f`, then follow it.'
const EXPECTED_DEV_POINTER =
  'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca-dev orchestration brief --dispatch ctx_7a1e3c9b4d2f`, then follow it.'

const TERMINAL_MODE: AgentLaunchModeReceipt = {
  mode: 'terminal',
  preferred: 'terminal',
  reason: 'requested',
  detail: 'Terminal launch selected.'
}

function makeWindowsStore(overrides?: {
  terminalWindowsShell?: string
  connectionId?: string | null
  worktreePath?: string
  projectRuntimeKind?: 'windows-host' | 'wsl'
}) {
  const worktreePath = overrides?.worktreePath ?? 'C:\\Users\\alice\\repo'
  const connectionId = overrides?.connectionId ?? null
  const repo = {
    id: 'repo_1',
    path: worktreePath,
    displayName: 'repo',
    connectionId,
    ...(overrides?.projectRuntimeKind
      ? {
          executionRuntime:
            overrides.projectRuntimeKind === 'wsl'
              ? { kind: 'wsl' as const, distro: 'Ubuntu' }
              : { kind: 'windows-host' as const }
        }
      : {})
  }
  return {
    getSettings: () => ({
      workspaceDir: 'C:\\Users\\alice\\workspaces',
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: '',
      branchPrefixCustom: '',
      ...(overrides?.terminalWindowsShell
        ? { terminalWindowsShell: overrides.terminalWindowsShell }
        : {})
    }),
    getRepo: () => repo,
    getRepos: () => [repo],
    getFolderWorkspace: () => null,
    getWorktreeMeta: () => undefined,
    getAllWorktreeMeta: () => ({}),
    getGitHubCache: () => ({})
  }
}

describe('Windows worker dispatch brief pointer launch and delivery', () => {
  const openDbs: OrchestrationDb[] = []
  const activeWaits: string[] = []

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    while (activeWaits.length > 0) {
      const dispatchId = activeWaits.pop()
      if (dispatchId) {
        cancelWorkerStartWait(dispatchId)
      }
    }
    while (openDbs.length > 0) {
      openDbs.pop()?.close()
    }
  })

  it('builds the exact one-line pointer with intact backticks and quotes it safely for PowerShell and cmd.exe', () => {
    expect(buildWindowsDispatchBriefPointer(DISPATCH_ID, 'orca')).toBe(EXPECTED_POINTER)
    expect(buildWindowsDispatchBriefPointer(DISPATCH_ID, 'orca-dev')).toBe(EXPECTED_DEV_POINTER)

    for (const agent of [
      'codex',
      'claude',
      'pi',
      'antigravity',
      'opencode',
      'copilot',
      'grok'
    ] as const) {
      for (const shell of ['powershell', 'cmd'] as const) {
        const offered = planStartupWithPromptCandidate(
          {
            agent,
            cmdOverrides: {},
            platform: 'win32',
            shell,
            suppressStartupUpdatePrompt: true
          },
          EXPECTED_POINTER,
          { provesAgentInFront: true }
        )

        expect(offered.promptCarried).toBe(true)
        const plan: AgentStartupPlan | null = offered.plan
        expect(plan).not.toBeNull()
        expect(plan?.followupPrompt).toBeNull()

        // PowerShell must single-quote the prompt so backticks are never treated as escapes.
        if (shell === 'powershell') {
          expect(plan!.launchCommand).toContain(`'${EXPECTED_POINTER}'`)
          expect(plan!.launchCommand).not.toContain(`"${EXPECTED_POINTER}"`)
        } else {
          expect(plan!.launchCommand).toContain(`"${EXPECTED_POINTER}"`)
        }

        const tokenized = tokenizeStartupCommand(plan!.launchCommand, shell)
        expect(tokenized.ok).toBe(true)
        if (tokenized.ok) {
          expect(tokenized.tokens).toContain(EXPECTED_POINTER)
          const promptIndex = tokenized.tokens.indexOf(EXPECTED_POINTER)
          expect(tokenized.spans[promptIndex]?.divergesFromShell).toBe(false)
        }
      }
    }
  })

  it('resolves startupPrompt only for fresh native Windows launches of launch-arg-capable agents', async () => {
    const baseRuntime = (
      storeOverrides?: Parameters<typeof makeWindowsStore>[0]
    ): Parameters<typeof resolveWindowsWorkerStartupPrompt>[0]['runtime'] => {
      const store = makeWindowsStore(storeOverrides)
      const runtime = new OrcaRuntimeService(null)
      vi.spyOn(runtime, 'requireStore').mockReturnValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the store methods read by resolveWindowsWorkerStartupPrompt.
        store as unknown as ReturnType<OrcaRuntimeService['requireStore']>
      )
      vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies the managed worktree fields read by resolveWindowsWorkerStartupPrompt.
        {
          id: 'repo_1::C:\\Users\\alice\\repo',
          repoId: 'repo_1',
          path: storeOverrides?.worktreePath ?? 'C:\\Users\\alice\\repo'
        } as Awaited<ReturnType<OrcaRuntimeService['showManagedWorktree']>>
      )
      vi.spyOn(runtime, 'showRepo').mockResolvedValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies the repo fields read by resolveWindowsWorkerStartupPrompt.
        store.getRepo() as unknown as Awaited<ReturnType<OrcaRuntimeService['showRepo']>>
      )
      return runtime
    }

    // Fresh native Windows launch for claude (packaged build -> orca, dev build -> orca-dev)
    vi.spyOn(appEnvironment, 'hasAppEnvironment').mockReturnValue(true)
    vi.spyOn(appEnvironment, 'getAppEnvironment').mockReturnValue({
      ...appEnvironment.getAppEnvironment(),
      isPackaged: () => true
    })
    await expect(
      resolveWindowsWorkerStartupPrompt({
        runtime: baseRuntime(),
        dispatchId: DISPATCH_ID,
        agent: 'claude',
        mode: TERMINAL_MODE,
        reusesTerminal: false,
        retainedChat: false,
        resolvedWorktree: { id: 'repo_1::C:\\Users\\alice\\repo', repoId: 'repo_1' },
        creationTarget: undefined,
        devMode: false,
        platform: 'win32'
      })
    ).resolves.toBe(EXPECTED_POINTER)

    await expect(
      resolveWindowsWorkerStartupPrompt({
        runtime: baseRuntime(),
        dispatchId: DISPATCH_ID,
        agent: 'claude',
        mode: TERMINAL_MODE,
        reusesTerminal: false,
        retainedChat: false,
        resolvedWorktree: { id: 'repo_1::C:\\Users\\alice\\repo', repoId: 'repo_1' },
        creationTarget: undefined,
        devMode: true,
        platform: 'win32'
      })
    ).resolves.toBe(EXPECTED_DEV_POINTER)

    // Codex launches bare and receives the pointer via paste: its startup color-query reply would interrupt an argv-started turn
    await expect(
      resolveWindowsWorkerStartupPrompt({
        runtime: baseRuntime(),
        dispatchId: DISPATCH_ID,
        agent: 'codex',
        mode: TERMINAL_MODE,
        reusesTerminal: false,
        retainedChat: false,
        resolvedWorktree: { id: 'repo_1::C:\\Users\\alice\\repo', repoId: 'repo_1' },
        creationTarget: undefined,
        devMode: false,
        platform: 'win32'
      })
    ).resolves.toBeUndefined()

    // stdin-after-start agent (muse) launches bare and receives pointer via paste
    await expect(
      resolveWindowsWorkerStartupPrompt({
        runtime: baseRuntime(),
        dispatchId: DISPATCH_ID,
        agent: 'muse',
        mode: TERMINAL_MODE,
        reusesTerminal: false,
        retainedChat: false,
        resolvedWorktree: { id: 'repo_1::C:\\Users\\alice\\repo', repoId: 'repo_1' },
        creationTarget: undefined,
        devMode: false,
        platform: 'win32'
      })
    ).resolves.toBeUndefined()

    // Reused terminal uses paste path, not argv
    await expect(
      resolveWindowsWorkerStartupPrompt({
        runtime: baseRuntime(),
        dispatchId: DISPATCH_ID,
        agent: 'claude',
        mode: TERMINAL_MODE,
        reusesTerminal: true,
        retainedChat: false,
        resolvedWorktree: { id: 'repo_1::C:\\Users\\alice\\repo', repoId: 'repo_1' },
        creationTarget: undefined,
        devMode: false,
        platform: 'win32'
      })
    ).resolves.toBeUndefined()

    // Non-Windows platforms (macOS, Linux), WSL, and SSH stay unchanged (undefined)
    for (const nonWindowsPlatform of ['darwin', 'linux'] as const) {
      await expect(
        resolveWindowsWorkerStartupPrompt({
          runtime: baseRuntime(),
          dispatchId: DISPATCH_ID,
          agent: 'claude',
          mode: TERMINAL_MODE,
          reusesTerminal: false,
          retainedChat: false,
          resolvedWorktree: { id: 'repo_1::C:\\Users\\alice\\repo', repoId: 'repo_1' },
          creationTarget: undefined,
          devMode: false,
          platform: nonWindowsPlatform
        })
      ).resolves.toBeUndefined()
    }

    // WSL UNC path
    await expect(
      resolveWindowsWorkerStartupPrompt({
        runtime: baseRuntime({ worktreePath: '\\\\wsl$\\Ubuntu\\home\\alice\\repo' }),
        dispatchId: DISPATCH_ID,
        agent: 'claude',
        mode: TERMINAL_MODE,
        reusesTerminal: false,
        retainedChat: false,
        resolvedWorktree: {
          id: 'repo_1::\\\\wsl$\\Ubuntu\\home\\alice\\repo',
          repoId: 'repo_1'
        },
        creationTarget: undefined,
        devMode: false,
        platform: 'win32'
      })
    ).resolves.toBeUndefined()

    // WSL default shell
    await expect(
      resolveWindowsWorkerStartupPrompt({
        runtime: baseRuntime({ terminalWindowsShell: 'wsl.exe' }),
        dispatchId: DISPATCH_ID,
        agent: 'claude',
        mode: TERMINAL_MODE,
        reusesTerminal: false,
        retainedChat: false,
        resolvedWorktree: { id: 'repo_1::C:\\Users\\alice\\repo', repoId: 'repo_1' },
        creationTarget: undefined,
        devMode: false,
        platform: 'win32'
      })
    ).resolves.toBeUndefined()

    // SSH remote repo
    await expect(
      resolveWindowsWorkerStartupPrompt({
        runtime: baseRuntime({ connectionId: 'ssh_1' }),
        dispatchId: DISPATCH_ID,
        agent: 'claude',
        mode: TERMINAL_MODE,
        reusesTerminal: false,
        retainedChat: false,
        resolvedWorktree: { id: 'repo_1::C:\\Users\\alice\\repo', repoId: 'repo_1' },
        creationTarget: undefined,
        devMode: false,
        platform: 'win32'
      })
    ).resolves.toBeUndefined()
  })

  it('pastes only the single-line pointer (no lead line) on native Windows reused/stdin terminals, and leaves non-Windows byte-for-byte unchanged', async () => {
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const run = db.createRun({
      objective: 'Delivery test',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_c:leaf_c'
    })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: 'tab_c:leaf_c' },
      maxDepth: 4,
      taskSpec: 'Implement feature X\nLine 2',
      taskRunId: run.id,
      startOptions: { agent: 'muse' },
      runtimeEpoch: 'epoch_1'
    })
    const { task, dispatch } = started
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_w:leaf_w',
      processIncarnation: 'inc_1',
      worktreeId: 'repo_1::wt',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })

    const runtime = new OrcaRuntimeService(null)
    runtime.setOrchestrationDb(db)
    const sentCalls: { prompt: string; leadLine: string | undefined }[] = []
    vi.spyOn(runtime, 'sendTerminalAgentPrompt').mockImplementation(
      async (handle, prompt, options) => {
        sentCalls.push({ prompt, leadLine: options?.leadLine })
        return { handle, accepted: true, bytesWritten: prompt.length }
      }
    )

    // Native Windows paste path (reused terminal / stdin-after-start like Muse)
    vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'orca',
      runsOnNativeWindows: true
    })
    await deliverWorkerDispatchPreamble({
      runtime,
      db,
      structuredSession: null,
      terminalHandle: 'term_worker',
      dispatchId: dispatch.id,
      dispatchDepth: dispatch.depth,
      runId: run.id,
      taskId: task.id,
      taskSpec: task.spec,
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_win',
      launchedAgent: 'muse'
    })
    expect(sentCalls).toHaveLength(1)
    expect(sentCalls[0].prompt).toBe(buildWindowsDispatchBriefPointer(dispatch.id, 'orca'))
    expect(sentCalls[0].leadLine).toBeUndefined()

    // Non-Windows (macOS / Linux / WSL / SSH): output is byte-for-byte identical to buildDispatchPreamble
    const expectedNonWindowsPreamble = buildDispatchPreamble({
      canDispatchSubWorkers: dispatch.depth < runtime.getNestedWorkerMaxDepth(),
      taskId: task.id,
      dispatchId: dispatch.id,
      taskSpec: task.spec,
      coordinatorHandle: 'term_coord',
      workerHandle: 'term_worker',
      devMode: false,
      cliCommand: 'orca',
      runsOnNativeWindows: false,
      runsInAntigravity: false,
      unreadMail: false
    })
    vi.spyOn(runtime, 'getTerminalOrchestrationCliTarget').mockReturnValue({
      cliCommand: 'orca',
      runsOnNativeWindows: false
    })
    await deliverWorkerDispatchPreamble({
      runtime,
      db,
      structuredSession: null,
      terminalHandle: 'term_worker',
      dispatchId: dispatch.id,
      dispatchDepth: dispatch.depth,
      runId: run.id,
      taskId: task.id,
      taskSpec: task.spec,
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_posix',
      launchedAgent: 'claude'
    })
    expect(sentCalls).toHaveLength(2)
    expect(sentCalls[1].prompt).toBe(expectedNonWindowsPreamble)
    expect(sentCalls[1].leadLine).toBe(ORCA_DISPATCH_PROMPT_LEAD_LINE)
  })

  it('skips PTY paste on fresh launch-arg delivery and observes turn start when orchestration brief is fetched', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_TEST_TIME_MS)
    const db = new OrchestrationDb(':memory:')
    openDbs.push(db)
    const run = db.createRun({
      objective: 'Fresh launch delivery',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: 'tab_c:leaf_c'
    })
    const started = db.createStartingWorkerDispatch({
      creator: { kind: 'terminal', handle: 'term_coord', paneKey: 'tab_c:leaf_c' },
      maxDepth: 4,
      taskSpec: 'Verify fresh launch arg delivery',
      taskRunId: run.id,
      startOptions: { agent: 'claude' },
      runtimeEpoch: 'epoch_1'
    })
    const { task, dispatch } = started
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: 'tab_w:leaf_w',
      processIncarnation: 'inc_1',
      worktreeId: 'repo_1::C:\\Users\\alice\\repo',
      effects: [],
      setupState: 'not_applicable',
      terminalOwnership: 'created'
    })

    const runtime = new OrcaRuntimeService(null)
    runtime.setOrchestrationDb(db)
    const sendSpy = vi.spyOn(runtime, 'sendTerminalAgentPrompt')
    vi.spyOn(runtime, 'getTerminalPromptRequestBinding').mockReturnValue({
      ptyId: 'pty_1',
      processIncarnation: 'inc_1',
      generation: 1
    })
    // Simulate observeTerminalAgentPrompt waiting until aborted by brief_fetched_at.
    vi.spyOn(runtime, 'observeTerminalAgentPrompt').mockImplementation(
      (_handle, _prompt, _timeoutMs, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('request_aborted')), {
            once: true
          })
        })
    )

    const carried = createCarriedWorkerReadiness({
      runtime,
      db,
      dispatchId: dispatch.id,
      handle: 'term_worker',
      agent: 'claude',
      requestId: 'req_carried'
    })
    const effects: WorkerEffect[] = []
    const settlePromise = deliverAndSettleWorkerStartReadiness({
      runtime,
      db,
      run,
      task,
      dispatchId: dispatch.id,
      dispatchDepth: dispatch.depth,
      structuredSession: null,
      terminalHandle: 'term_worker',
      coordinatorHandle: 'term_coord',
      devMode: false,
      requestId: 'req_carried',
      agent: 'claude',
      launchedAgent: 'claude',
      startupPromptCarried: true,
      carriedPromptDelivery: carried.promptDelivery(),
      setupReceipt: EXISTING_WORKTREE_SETUP,
      launchReceipt: createWorkerLaunchReceipt({ agent: 'claude' }),
      mode: TERMINAL_MODE,
      timeoutMs: 10_000,
      readinessDeadline: FIXED_TEST_TIME_MS + 10_000,
      effects,
      terminalRevealWarning: undefined,
      onStage: () => undefined
    })

    // Simulate the launched worker running `orca orchestration brief --dispatch <id>`.
    queueMicrotask(() => {
      db.recordDispatchBriefFetched(dispatch.id)
    })

    const settled = await settlePromise
    expect(sendSpy).not.toHaveBeenCalled()
    expect(settled).toMatchObject({ state: 'ready', turnStart: 'observed' })
    expect(db.getDispatchContextById(dispatch.id)?.brief_fetched_at).toEqual(expect.any(String))
  })

  it('uses brief fetch or real turn-start observation for carried readiness without waiting on composer idle, and keeps the 10-minute never-ready report', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_TEST_TIME_MS)

    const createCarriedFixture = (agent: 'pi' | 'claude') => {
      const db = new OrchestrationDb(':memory:')
      openDbs.push(db)
      const run = db.createRun({
        objective: `Carried readiness (${agent})`,
        coordinatorHandle: 'term_coord',
        coordinatorPaneKey: 'tab_c:leaf_c'
      })
      const started = db.createStartingWorkerDispatch({
        creator: { kind: 'terminal', handle: 'term_coord', paneKey: 'tab_c:leaf_c' },
        maxDepth: 4,
        taskSpec: `Verify real carried readiness for ${agent}`,
        taskRunId: run.id,
        startOptions: { agent },
        runtimeEpoch: 'epoch_1'
      })
      const { task, dispatch } = started
      activeWaits.push(dispatch.id)
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle: 'term_worker',
        paneKey: 'tab_w:leaf_w',
        processIncarnation: 'inc_1',
        worktreeId: 'repo_1::C:\\Users\\alice\\repo',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })

      const runtime = new OrcaRuntimeService(null)
      runtime.setOrchestrationDb(db)
      const sendSpy = vi.spyOn(runtime, 'sendTerminalAgentPrompt')
      // Simulate a live mid-turn agent: tui-idle never resolves until aborted.
      vi.spyOn(runtime, 'waitForTerminal').mockImplementation(
        (_handle, opts) =>
          new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener('abort', () => reject(new Error('request_aborted')), {
              once: true
            })
          })
      )
      vi.spyOn(runtime, 'getTerminalPromptRequestBinding').mockReturnValue({
        ptyId: 'pty_1',
        processIncarnation: 'inc_1',
        generation: 1
      })
      let activity: {
        generation: number
        permissionSequence: number
        workingSequence: number
        explicitWorkingStartedAt: number | null
        outputSequence: number
        status: 'working' | 'permission' | 'idle' | null
      } = {
        generation: 1,
        permissionSequence: 0,
        workingSequence: 0,
        explicitWorkingStartedAt: null,
        outputSequence: 0,
        status: null
      }
      // Exercise real OrcaRuntimeWithAgentPromptRequestCorrelation.observeTerminalAgentPrompt (not mocked).
      vi.spyOn(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests spy on the protected activity reader used by real observeTerminalAgentPrompt.
        runtime as unknown as { getAgentPromptActivity: () => typeof activity },
        'getAgentPromptActivity'
      ).mockImplementation(() => activity)
      vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => undefined)

      const requestId = `req_${agent}_${dispatch.id}`
      const carried = createCarriedWorkerReadiness({
        runtime,
        db,
        dispatchId: dispatch.id,
        handle: 'term_worker',
        agent,
        requestId
      })
      const effects: WorkerEffect[] = []
      const launchReceipt = createWorkerLaunchReceipt({ agent })
      const runHandOver = () =>
        handOverWhenReady({
          runtime,
          structuredSession: null,
          workerChat: false,
          setupStage: {
            db,
            dispatchId: dispatch.id,
            worktreeId: 'repo_1::C:\\Users\\alice\\repo',
            terminalHandle: 'term_worker',
            setup: EXISTING_WORKTREE_SETUP,
            effects
          },
          readiness: {
            agent,
            reusesTerminal: false,
            carriedPrompt: carried.carriedPrompt
          },
          timeoutMs: 10_000,
          readinessDeadline: FIXED_TEST_TIME_MS + 10_000,
          launchedAt: FIXED_TEST_TIME_MS,
          receipt: {
            runId: run.id,
            taskId: task.id,
            launch: launchReceipt,
            mode: TERMINAL_MODE,
            warning: undefined
          },
          onSetupFailed: () => undefined,
          handOver: (deliveryDeadline = FIXED_TEST_TIME_MS + 10_000) =>
            deliverAndSettleWorkerStartReadiness({
              runtime,
              db,
              run,
              task,
              dispatchId: dispatch.id,
              dispatchDepth: dispatch.depth,
              structuredSession: null,
              terminalHandle: 'term_worker',
              coordinatorHandle: 'term_coord',
              devMode: false,
              requestId,
              agent,
              launchedAgent: agent,
              startupPromptCarried: true,
              carriedPromptDelivery: carried.promptDelivery(),
              setupReceipt: EXISTING_WORKTREE_SETUP,
              launchReceipt,
              mode: TERMINAL_MODE,
              timeoutMs: 10_000,
              readinessDeadline: deliveryDeadline,
              effects,
              terminalRevealWarning: undefined,
              onStage: () => undefined
            }),
          bindTerminal: () => undefined,
          unbindTerminal: () => undefined,
          onHandedOver: () => undefined,
          fail: async () => undefined
        })

      return {
        db,
        run,
        runtime,
        dispatch,
        sendSpy,
        runHandOver,
        setHookWorking: () => {
          activity = {
            ...activity,
            workingSequence: 1,
            explicitWorkingStartedAt: FIXED_TEST_TIME_MS + 200,
            status: 'working'
          }
        },
        setHookOnlyWorking: () => {
          activity = {
            ...activity,
            explicitWorkingStartedAt: FIXED_TEST_TIME_MS + 500,
            status: 'working'
          }
        }
      }
    }

    // 1. tui-idle agent (Pi): mid-turn Pi never reaches tui-idle, yet brief_fetched_at settles immediately without 60s wait.
    const piReady = createCarriedFixture('pi')
    const piReadyPromise = piReady.runHandOver()
    await vi.advanceTimersByTimeAsync(100)
    piReady.db.recordDispatchBriefFetched(piReady.dispatch.id)
    expect(await piReadyPromise).toMatchObject({ state: 'ready', turnStart: 'observed' })
    expect(piReady.sendSpy).not.toHaveBeenCalled()

    // 2. tui-idle agent (Pi) that never fetches its brief: enters awaiting_agent at foreground timeout, then fires 10-min never-ready report.
    const piHung = createCarriedFixture('pi')
    const piHungPromise = piHung.runHandOver()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await piHungPromise).toMatchObject({ state: 'starting', stage: 'awaiting_agent' })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(piHung.db.getWorkerDispatch(piHung.dispatch.id)).toMatchObject({
      state: 'failed',
      stage: 'agent_readiness'
    })
    expect(piHung.db.getWorkerDispatch(piHung.dispatch.id)?.last_error).toContain('10 min')

    // 3. Hook agent (Claude): mid-turn Claude never reaches tui-idle, yet real observeTerminalAgentPrompt settles immediately on working hook.
    const claudeReady = createCarriedFixture('claude')
    const claudeReadyPromise = claudeReady.runHandOver()
    await vi.advanceTimersByTimeAsync(100)
    claudeReady.setHookWorking()
    await vi.advanceTimersByTimeAsync(100)
    expect(await claudeReadyPromise).toMatchObject({ state: 'ready', turnStart: 'observed' })
    expect(claudeReady.sendSpy).not.toHaveBeenCalled()

    // 4. Hook agent (Claude) that never starts a turn or fetches brief: never ready at spawn, enters awaiting_agent, then fails at 10 min.
    const claudeHung = createCarriedFixture('claude')
    const claudeHungPromise = claudeHung.runHandOver()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await claudeHungPromise).toMatchObject({ state: 'starting', stage: 'awaiting_agent' })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(claudeHung.db.getWorkerDispatch(claudeHung.dispatch.id)).toMatchObject({
      state: 'failed',
      stage: 'agent_readiness'
    })
    expect(claudeHung.db.getWorkerDispatch(claudeHung.dispatch.id)?.last_error).toContain('10 min')

    // 5. Hook agent (Claude) where brief fetch wins before turn-start poll: releases the carried registration so a later hook-only send still observes its turn start.
    const claudeBriefWins = createCarriedFixture('claude')
    const claudeBriefPromise = claudeBriefWins.runHandOver()
    claudeBriefWins.db.recordDispatchBriefFetched(claudeBriefWins.dispatch.id)
    expect(await claudeBriefPromise).toMatchObject({ state: 'ready', turnStart: 'observed' })

    const followUpPrompt = claudeBriefWins.runtime.registerCarriedLaunchPromptDelivery(
      'term_worker',
      'claude',
      'req_followup_after_brief'
    )
    expect(followUpPrompt).toBeDefined()
    const observeFollowUp = claudeBriefWins.runtime.observeTerminalAgentPrompt(
      'term_worker',
      followUpPrompt!,
      1_000
    )
    claudeBriefWins.setHookOnlyWorking()
    await vi.advanceTimersByTimeAsync(100)
    expect(await observeFollowUp).toMatchObject({
      requestId: 'req_followup_after_brief',
      stages: ['input_accepted', 'turn_started']
    })
  })

  it('builds valid launch plans without altering non-Windows empty-prompt launches', () => {
    const plan = buildAgentStartupPlan({
      agent: 'codex',
      prompt: '',
      cmdOverrides: {},
      platform: 'darwin',
      allowEmptyPromptLaunch: true,
      suppressStartupUpdatePrompt: true
    })
    expect(plan).not.toBeNull()
    expect(plan?.launchCommand).toContain('check_for_update_on_startup=false')
    expect(plan?.launchCommand).not.toContain('orchestration brief')
  })
})
