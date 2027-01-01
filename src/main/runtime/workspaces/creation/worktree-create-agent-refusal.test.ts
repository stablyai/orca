import { expect, it, vi } from 'vitest'
import { WINDOWS_ONLY_AGENT_CLI_DIR } from '../../../codex-cli/windows-only-agent-cli'
import { WorktreeCreate } from '#shared/rpc-contract/workspaces/worktree-create-params'
import { trackTerminalSpawnDispatch } from '../../../agent-launch/agent-launch-not-started'
import {
  AgentLaunchExecutionError,
  agentLaunchReplayAnswer
} from '../../rpc/methods/agent-launch/agent-launch-execution-outcome'
import { launchFailureWithoutEffectsCode } from '../../rpc/methods/agent-launch/agent-launch-failure-code'
import { buildManagedWorktreeCreateArgs } from '../../rpc/methods/workspaces/worktree-create-args'
import { mapRuntimeError } from '../../rpc/responses/rpc-response'
import { WslHostWindowsOnlyAgentError } from '../../terminal/launch/wsl-host-agent-terminal-launch'
import { ManagedWorktreeCreation } from './managed-worktree-creation'
import { refuseWindowsOnlyCreateAgent } from './worktree-create-agent-refusal'
import { startRuntimeLocalWorktreeTerminals } from '../startup/runtime-local-worktree-terminal-startup'
import { startLocalCreateTerminals } from '../../../workspaces/creation/local/local-create-terminals'
import { buildLocalCreateResult } from '../../../workspaces/creation/local/local-create-result'
import { waitForStructuredSetupTerminal } from './structured-setup-wait'

vi.mock('../../../wsl/filesystem/wsl-guest-windows-drive-path', async (original) => ({
  ...(await original<object>()),
  isWslHostOrcadProcessAsync: async () => true
}))
vi.mock('../../../codex-cli/command', async (original) => ({
  ...(await original<object>()),
  resolveGuestNativeAgentCommandAsync: async (name: string) =>
    `${WINDOWS_ONLY_AGENT_CLI_DIR}/${name}`
}))
vi.mock('../../../preflight/managed-agent-detection', async (original) => ({
  ...(await original<object>()),
  readInstalledManagedAgents: async () => []
}))

it('answers a create refused for a Windows-only agent with its reason, not an unknown launch', async () => {
  const forAgent = vi
    .fn()
    .mockRejectedValue(new WslHostWindowsOnlyAgentError('claude is installed only on Windows'))
  const host = {
    requireStore: () => ({ getSettings: () => ({}), getRepos: () => [] }),
    resolveRepo: async () => ({ id: 'repo', path: '/home/dev/app' }),
    getLifecycle: () => null
  }
  const creation = new ManagedWorktreeCreation(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create refused before its workspace reads only these.
    ...([host, { forAgent }] as unknown as ConstructorParameters<typeof ManagedWorktreeCreation>)
  )
  const refused = await creation
    .create({ repoSelector: 'repo', name: 'app', startupAgent: 'claude' })
    .catch((error: unknown) => error)
  const code = launchFailureWithoutEffectsCode(
    refused,
    'create-worktree',
    trackTerminalSpawnDispatch()
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a closed tab's answer reads the context.
  const context = {} as never
  const answer = agentLaunchReplayAnswer(new AgentLaunchExecutionError(refused, code), context)

  expect(mapRuntimeError('1', { runtimeId: 'host' }, answer)).toMatchObject({
    error: { code: 'agent_unconfigured', message: 'claude is installed only on Windows' }
  })
})

it('refuses a create whose agent the window starts later, and leaves the first terminal to the host', async () => {
  const args = buildManagedWorktreeCreateArgs(
    WorktreeCreate.parse({ repo: 'repo', name: 'app', agentStartedLater: 'claude' }),
    {}
  )
  // An agent named as the creator would make the host skip that terminal.
  expect(args.createdWithAgent).toBeUndefined()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only whether the repo is remote.
  const repo = { id: 'repo', path: '/home/dev/app' } as never
  const create = (disabledTuiAgents: 'claude'[]) =>
    refuseWindowsOnlyCreateAgent(Promise.resolve({}), args, repo, { disabledTuiAgents })

  await expect(create([])).rejects.toMatchObject({
    code: 'agent_unconfigured',
    message: expect.stringContaining('only on Windows')
  })
  await expect(create(['claude'])).resolves.toEqual({})
})

it('holds a desktop create until a wait-for-setup runner finishes for its later agent', async () => {
  const setupFinished = Promise.withResolvers<{ exitCode: number | null }>()
  const observationStarted = Promise.withResolvers<void>()
  let provisionOptions: { observeSetupCompletion?: boolean; callerProvidesSurface?: boolean } = {}
  let waitedHandle: string | undefined
  const runtime = {
    parts: {
      workspaceCreation: {
        provisionManagedWorktreeTerminals: async (options: typeof provisionOptions) => {
          provisionOptions = options
          return { setupSpawned: true, setupTerminalHandle: 'setup-terminal' }
        },
        waitForSetupTerminalCompletion: (handle: string) => {
          waitedHandle = handle
          observationStarted.resolve()
          return setupFinished.promise
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixture supplies the later-agent marker, workspace creation ports, and timer used by either branch.
  const create = {
    args: { agentStartedLater: 'claude' },
    runtime,
    timing: { time: async (_label: string, operation: () => Promise<unknown>) => operation() }
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this branch reads only the worktree id and path.
  const worktree = { id: 'worktree', path: '/repo' } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this branch reads only the runner path, wait policy, and environment.
  const setup = {
    runnerScriptPath: '/repo/setup-runner.sh',
    waitForAgentStartup: true,
    envVars: {}
  } as never
  let settled = false
  const created = startLocalCreateTerminals(create, worktree, {
    defaultTabs: undefined,
    setup
  }).then((result) => {
    settled = true
    return result
  })

  await observationStarted.promise
  await Promise.resolve()
  expect(settled).toBe(false)
  expect(provisionOptions.observeSetupCompletion).toBe(true)
  expect(provisionOptions.callerProvidesSurface).toBe(true)
  expect(waitedHandle).toBe('setup-terminal')

  setupFinished.resolve({ exitCode: 0 })
  await expect(created).resolves.toMatchObject({ didSpawnSetup: true, terminalsProvisioned: true })
})

it('holds a remote create until a wait-for-setup runner finishes for its later agent', async () => {
  const setupFinished = Promise.withResolvers<{ exitCode: number | null }>()
  const observationStarted = Promise.withResolvers<void>()
  let observeSetupCompletion = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies every field and port the later-agent setup branch reads.
  const create = {
    request: { agentStartedLater: 'claude' },
    repo: { id: 'repo' },
    worktree: { id: 'worktree', path: '/repo' },
    setup: { runnerScriptPath: '/repo/setup-runner.sh', waitForAgentStartup: true, envVars: {} },
    ports: {
      canSpawn: true,
      createTerminal: async () => ({ handle: 'unused', worktreeId: 'worktree', title: null }),
      pasteDraft: () => {},
      sendFollowup: () => {},
      provision: async (options: { observeSetupCompletion?: boolean }) => {
        observeSetupCompletion = options.observeSetupCompletion === true
        return { setupSpawned: true, setupTerminalHandle: 'setup-terminal' }
      },
      waitForSetupTerminalCompletion: () => {
        observationStarted.resolve()
        return setupFinished.promise
      },
      activate: () => {}
    }
  } as never
  const started = startRuntimeLocalWorktreeTerminals(create)
  let settled = false
  void started.then(() => {
    settled = true
  })

  await observationStarted.promise
  await Promise.resolve()
  expect(settled).toBe(false)
  expect(observeSetupCompletion).toBe(true)

  setupFinished.resolve({ exitCode: 0 })
  await expect(started).resolves.toMatchObject({
    didSpawnSetup: true,
    setupTerminalHandle: 'setup-terminal'
  })
})

it('does not observe or wait for immediate setup, sequenced startup, or a promised chat', async () => {
  let waited = false
  const observed: boolean[] = []
  const start = async (extra: Record<string, unknown>) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies every request field and port the no-wait branches read.
    const args = {
      repo: { id: 'repo' },
      worktree: { id: 'worktree', path: '/repo' },
      ...extra,
      ports: {
        canSpawn: true,
        createTerminal: async () => ({ handle: 'startup', worktreeId: 'worktree', title: null }),
        pasteDraft: () => {},
        sendFollowup: () => {},
        provision: async (options: { observeSetupCompletion?: boolean }) => {
          observed.push(options.observeSetupCompletion === true)
          return { setupSpawned: true, setupTerminalHandle: 'setup-terminal' }
        },
        waitForSetupTerminalCompletion: () => {
          waited = true
          return Promise.resolve({ exitCode: 0 })
        },
        activate: () => {}
      }
    } as never
    return await startRuntimeLocalWorktreeTerminals(args)
  }

  await start({
    request: { agentStartedLater: 'claude' },
    setup: { runnerScriptPath: '/repo/setup-runner.sh', waitForAgentStartup: false, envVars: {} }
  })
  await start({
    request: { agentStartedLater: 'claude' },
    promisedAgentChat: true,
    setup: { runnerScriptPath: '/repo/setup-runner.sh', waitForAgentStartup: true, envVars: {} }
  })
  await start({
    request: { agentStartedLater: 'claude' },
    startup: { command: 'claude', env: {} },
    setup: { runnerScriptPath: '/repo/setup-runner.sh', waitForAgentStartup: true, envVars: {} }
  })

  expect(waited).toBe(false)
  expect(observed).not.toContain(true)
})

it('does not return host-provisioned setup and default tabs to the renderer', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the result builder reads only the supplied setup flag and timing method from this local create context.
  const context = {
    args: {},
    timing: { finish: () => ({}) }
  } as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies each prepared and staged value that result assembly reads.
  const created = {
    worktree: { id: 'worktree' },
    lineage: {},
    addResult: {},
    baseFallback: undefined,
    staleBase: undefined,
    taskFolder: null,
    includeCopyWarning: undefined,
    preparedSetup: {
      setup: { runnerScriptPath: '/repo/setup-runner.sh' },
      defaultTabs: { tabs: [] },
      companionWarnings: []
    },
    stagedStartup: { didSpawnSetup: true, terminalsProvisioned: true }
  } as never

  const result = buildLocalCreateResult(context, created)

  expect(result.setup).toBeUndefined()
  expect(result.defaultTabs).toBeUndefined()
})

it('treats setup observation failure as completion evidence rather than a launch failure', async () => {
  const waiting = waitForStructuredSetupTerminal(
    {
      waitForSetupTerminalCompletion: async () => {
        throw new Error('terminal disappeared')
      }
    },
    'setup-terminal'
  )

  await expect(waiting).resolves.toBeUndefined()
})

it('stops observing setup after the structured wait timeout', async () => {
  vi.useFakeTimers()
  try {
    let signal: AbortSignal | undefined
    let settled = false
    const waiting = waitForStructuredSetupTerminal(
      {
        waitForSetupTerminalCompletion: (_handle, waitSignal) => {
          signal = waitSignal
          return new Promise(() => {})
        }
      },
      'setup-terminal'
    )
    void waiting.then(() => {
      settled = true
    })

    await vi.advanceTimersByTimeAsync(59_999)
    expect(settled).toBe(false)
    expect(signal?.aborted).toBe(false)

    await vi.advanceTimersByTimeAsync(1)
    await expect(waiting).resolves.toBeUndefined()
    expect(signal?.aborted).toBe(true)
  } finally {
    vi.useRealTimers()
  }
})
