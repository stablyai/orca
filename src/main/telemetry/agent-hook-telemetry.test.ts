import '../agent-hooks/server/testing/memory-agent-identity-store.test-fixture'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  agentHookFirstHeardSchema,
  agentHookFirstStartSchema,
  agentHookSetupEndedSchema
} from '../../shared/telemetry/schemas/telemetry-agent-hook-event-schemas'
import {
  agentStartedSchema,
  appOpenedSchema
} from '../../shared/telemetry/schemas/telemetry-app-event-schemas'
import * as tmuxProbe from '../../shared/agent-hook-listener/presence/tmux-host-attachment-probe'
import { buildRelayHookEnvelope } from '../../wsl-guest/agent-hooks/publication/agent-hook-envelope-build'
import { startAgentHookBirthProof } from '../agent-hooks/installation/agent-hook-birth-proof'
import {
  clearManagedAgentHookOutcomes,
  recordManagedAgentHookOutcomes
} from '../agent-hooks/installation/managed-agent-hook-status-report'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import {
  buildBody,
  GOOD_PANE,
  PANE,
  postHookEvent
} from '../agent-hooks/server/testing/server.test-fixtures'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { registerOnboardingHandlers } from '../ipc/onboarding'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import { publishCommittedPtySpawn } from '../ipc/pty/spawn/spawn-commit-publication'
import type { PtySpawnCommitInput } from '../ipc/pty/spawn/spawn-commit-assembly'
import type { AsyncProfileStateAuthority } from '../persistence/loading-store/profile-writing/profile-state-authority'
import { Store } from '../persistence/loading-store/store'
import { initTelemetry, setOptIn, shutdownTelemetry, trackAppOpenedOnce } from './client'

type CapturedMessage = {
  distinctId: string
  event: string
  properties: Record<string, unknown>
}
type IpcHandler = (event: never, ...args: unknown[]) => unknown

const captured: CapturedMessage[] = []
const ipcHandlers = new Map<string, IpcHandler>()
let sinkInstances = 0

vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_write_key'
  })
})

const ipcRegistrar: IpcHandleRegistrar = {
  handle: (channel, listener) => {
    ipcHandlers.set(channel, listener as IpcHandler)
  }
}

class LocalSinkPostHog {
  optedOut = false
  constructor() {
    sinkInstances += 1
  }
  optOut = () => {
    this.optedOut = true
    return Promise.resolve()
  }
  optIn = () => {
    this.optedOut = false
    return Promise.resolve()
  }
  capture = (message: CapturedMessage) => {
    captured.push(message)
  }
  on = () => () => {}
  flush = () => Promise.resolve()
  shutdown = () => Promise.resolve()
}

vi.mock('posthog-node', () => ({ PostHog: LocalSinkPostHog }))
vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: {
    handle: (channel: string, handler: IpcHandler) => {
      ipcHandlers.set(channel, handler)
    }
  }
}))
vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({
    getVersion: () => '1.6.0',
    getPath: () => tmpdir(),
    isPackaged: () => false
  }),
  hasAppEnvironment: () => true
}))
vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: vi.fn() })
}))

const tempDirs: string[] = []
const servers: AgentHookServer[] = []
const makeTempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function createTestStore(
  dir: string,
  options: { savedState?: string; writeDomains?: () => Promise<void> } = {}
): Store {
  const noop = async () => {}
  const writeDomains = options.writeDomains ?? noop
  return new Store({
    dataFile: join(dir, 'orca-data.json'),
    skipLayoutOwnerLoadRepairs: true,
    profileStateAuthority: {
      asynchronous: true,
      readSerializedState: () => options.savedState,
      assertWritable: () => {},
      abort: noop,
      assertCurrentRevision: noop,
      writeSerializedDomains: writeDomains,
      writeSerializedAutomationRuns: noop,
      writeAutomationRunsPatch: noop,
      writeSerializedState: writeDomains,
      writeCompleteSerializedDomains: writeDomains,
      quarantineDatabase: () => {
        throw new Error('unused')
      },
      close: noop
    } satisfies AsyncProfileStateAuthority
  })
}

function serializedProfile(overrides: {
  settings?: Partial<GlobalSettings>
  closedAt?: number | null
  outcome?: 'completed' | 'dismissed' | null
}): string {
  const base = getDefaultPersistedState('/home')
  return JSON.stringify({
    ...base,
    settings: {
      ...base.settings,
      telemetry: {
        optedIn: true,
        installId: '11111111-1111-4111-8111-111111111111',
        existedBeforeTelemetryRelease: false
      },
      ...overrides.settings
    },
    onboarding: {
      ...base.onboarding,
      closedAt: overrides.closedAt === undefined ? 1_700_000_000_000 : overrides.closedAt,
      outcome: overrides.outcome === undefined ? 'completed' : overrides.outcome
    }
  })
}

async function startTelemetry(store: Store): Promise<void> {
  const before = sinkInstances
  initTelemetry(store, (start) => {
    start()
  })
  await vi.waitFor(() => {
    expect(sinkInstances).toBeGreaterThan(before)
  })
}

const eventsNamed = (name: string) =>
  captured.filter((entry) => entry.event === name).map((entry) => entry.properties)

const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

function spawnTerminalAgent(
  store: Store,
  options: {
    paneKey: string
    agentKind?: 'claude-code' | 'codex' | 'opencode'
    launchAgent?: 'claude' | 'codex' | 'opencode'
    connectionId?: string
    wsl?: boolean
  }
): void {
  const agent = options.launchAgent ?? 'claude'
  const input = {
    state: {
      deps: { getSettings: () => store.getSettings(), sendPtySpawnedToRenderer: () => {} },
      args: {
        cols: 80,
        rows: 24,
        connectionId: options.connectionId,
        worktreeId: 'wt-1',
        tabId: options.paneKey.split(':')[0],
        launchAgent: agent,
        telemetry: {
          agent_kind: options.agentKind ?? 'claude-code',
          launch_source: 'tab_bar_quick_launch',
          request_kind: 'new'
        }
      },
      result: { id: `pty-${options.paneKey}`, pid: 1234, isReattach: false },
      provider: {},
      cwd: '/repo',
      metadataLeafId: options.paneKey.split(':')[1] ?? null,
      pendingRegistrationPtyId: null,
      effectiveSessionAppId: undefined,
      stablePaneOwner: null,
      provisionalPtySize: undefined,
      isDaemonHostSpawn: false,
      codexResumeHomeSelected: false,
      selectedCodexHomePath: null,
      codexSelectionTarget: options.wsl
        ? { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
        : { runtime: 'host' as const },
      codexHomeLaunchStartedAt: undefined,
      codexHomeLaunchStartedSequence: undefined,
      reattachedCodexHomeRoutes: new Map(),
      launchCommand: agent,
      preSpawnHiddenMarkId: null
    },
    nativeWindowsConptySpawn: false,
    seedPaneKey: options.paneKey,
    registration: {
      store: undefined,
      worktreeId: 'wt-1',
      shellOverride: undefined,
      rendererLaunchAuthority: null,
      launchedAgent: agent,
      freshSpawn: true
    },
    preAllocatedHandle: null,
    paneKey: options.paneKey,
    resumeArgvDropped: false,
    codexLaunchEnv: undefined,
    initiallyHidden: false,
    hiddenDelivery: 'runtime-owned' as const,
    response: { id: `pty-${options.paneKey}` }
  } as unknown as PtySpawnCommitInput
  publishCommittedPtySpawn(input)
}

async function createServer(endpointDir?: string): Promise<AgentHookServer> {
  const server = new AgentHookServer()
  servers.push(server)
  await server.start({
    env: 'production',
    userDataPath: endpointDir ?? makeTempDir('orca-hook-telemetry-server-'),
    statusHooksEnabled: true
  })
  return server
}

beforeEach(() => {
  captured.length = 0
  ipcHandlers.clear()
  clearManagedAgentHookOutcomes()
  for (const envVar of [
    'DO_NOT_TRACK',
    'ORCA_TELEMETRY_DISABLED',
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION'
  ]) {
    vi.stubEnv(envVar, '')
  }
})

afterEach(async () => {
  await shutdownTelemetry()
  while (servers.length > 0) {
    await servers.pop()?.stop()
  }
  clearManagedAgentHookOutcomes()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('hooks telemetry on the real hook server', () => {
  it('keeps silent starts silent and stamps hook fields on terminal agent_started', async () => {
    const store = createTestStore(makeTempDir('orca-hook-silent-'), {
      savedState: serializedProfile({
        settings: {
          agentStatusHooksEnabled: true,
          agentHookAdmission: { version: 3, phase: 'awaiting_launch' }
        }
      })
    })
    recordManagedAgentHookOutcomes([
      {
        agent: 'claude',
        state: 'skipped',
        skipReason: 'cli_not_found',
        configPath: '',
        managedHooksPresent: false,
        detail: 'CLI not found'
      }
    ])
    await startTelemetry(store)

    spawnTerminalAgent(store, { paneKey: PANE, agentKind: 'claude-code', launchAgent: 'claude' })
    spawnTerminalAgent(store, { paneKey: GOOD_PANE, agentKind: 'codex', launchAgent: 'codex' })
    spawnTerminalAgent(store, { paneKey: GOOD_PANE, connectionId: 'ssh:host-1' })
    spawnTerminalAgent(store, { paneKey: GOOD_PANE, wsl: true })

    const starts = eventsNamed('agent_started')
    expect(starts).toHaveLength(4)
    expect(starts[0]).toMatchObject({
      backend: 'pty',
      agent_kind: 'claude-code',
      hook_profile: 'new',
      hooks: 'on',
      hook_setup: 'cli_not_found',
      host: 'local'
    })
    expect(starts[1]).toMatchObject({ agent_kind: 'codex', hook_setup: 'unknown', host: 'local' })
    expect(starts[2]).toMatchObject({ host: 'ssh', hook_setup: 'unknown' })
    expect(starts[3]).toMatchObject({ host: 'wsl', hook_setup: 'unknown' })
    expect(eventsNamed('agent_hook_first_heard')).toEqual([])
    expect(store.getSettings().telemetry?.agentHookMilestones).toEqual({
      firstTerminalStartSeen: true
    })
  })

  it('counts a live local hook once with first_run yes (and no for a different pane)', async () => {
    const store = createTestStore(makeTempDir('orca-hook-local-'), {
      savedState: serializedProfile({
        settings: {
          agentStatusHooksEnabled: true,
          agentHookAdmission: { version: 3, phase: 'awaiting_launch' }
        }
      })
    })
    await startTelemetry(store)
    const server = await createServer()

    spawnTerminalAgent(store, { paneKey: PANE })
    expect(
      (
        await postHookEvent(
          server,
          buildBody({ hook_event_name: 'SessionStart', source: 'startup', session_id: 's-1' }),
          '/hook/claude'
        )
      ).status
    ).toBe(204)
    await postHookEvent(
      server,
      buildBody({ hook_event_name: 'UserPromptSubmit', session_id: 's-1', prompt: 'hi' }),
      '/hook/claude'
    )

    expect(eventsNamed('agent_hook_first_heard')).toEqual([
      expect.objectContaining({
        agent: 'claude',
        host: 'local',
        hook_profile: 'new',
        first_run: 'yes'
      })
    ])
    expect(store.getSettings().telemetry?.agentHookMilestones).toEqual({
      firstTerminalStartSeen: true,
      firstHookHeard: true
    })

    // First pane stays silent while a different pane fires -> first_run: no.
    captured.length = 0
    const store2 = createTestStore(makeTempDir('orca-hook-second-pane-'), {
      savedState: serializedProfile({ settings: { agentStatusHooksEnabled: true } })
    })
    await startTelemetry(store2)
    spawnTerminalAgent(store2, { paneKey: PANE })
    await postHookEvent(
      server,
      buildBody(
        { hook_event_name: 'SessionStart', source: 'startup', session_id: 's-2' },
        { paneKey: GOOD_PANE, tabId: 'tab-good' }
      ),
      '/hook/claude'
    )
    expect(eventsNamed('agent_hook_first_heard')).toEqual([
      expect.objectContaining({
        agent: 'claude',
        host: 'local',
        hook_profile: 'not_new',
        first_run: 'no'
      })
    ])
  })

  it('counts a live tmux OpenCode hook once', async () => {
    const store = createTestStore(makeTempDir('orca-hook-tmux-'), {
      savedState: serializedProfile({
        settings: {
          agentStatusHooksEnabled: true,
          agentHookAdmission: { version: 3, phase: 'awaiting_launch' }
        }
      })
    })
    await startTelemetry(store)
    const server = await createServer()
    const scope = {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'wt-1',
      workspaceKind: 'folder'
    } as const
    server.setTmuxManagedPtyResolver(async () => ({ pid: 42, incarnation: 'fixture', scope }))
    const tty = { tty: 'pts/1', tpgid: 43, startTime: '1', stat: 'S' }
    vi.spyOn(tmuxProbe, 'probeTmuxHostAttachments').mockResolvedValue({
      clients: [{ pid: 43, pane: '%1' }],
      rows: [
        { ...tty, pid: 42, ppid: 1, command: 'sh' },
        { ...tty, pid: 43, ppid: 42, pgid: 43, command: 'tmux' }
      ]
    })

    spawnTerminalAgent(store, { paneKey: PANE, agentKind: 'opencode', launchAgent: 'opencode' })
    const post = {
      ...buildBody({ hook_event_name: 'SessionStart', sessionID: 'oc-1' }),
      tmux: { pane: '%1', socket: '/fixture/tmux' }
    }
    await postHookEvent(server, post, '/hook/opencode')
    await postHookEvent(server, post, '/hook/opencode')

    expect(eventsNamed('agent_hook_first_heard')).toEqual([
      expect.objectContaining({
        agent: 'opencode',
        host: 'local',
        hook_profile: 'new',
        first_run: 'yes'
      })
    ])
  })

  it('counts a live WSL relay hook once and ignores replay and non-WSL remote relays', async () => {
    const store = createTestStore(makeTempDir('orca-hook-wsl-'), {
      savedState: serializedProfile({
        settings: {
          agentStatusHooksEnabled: true,
          agentHookAdmission: { version: 3, phase: 'awaiting_launch' }
        }
      })
    })
    await startTelemetry(store)
    const server = await createServer()

    spawnTerminalAgent(store, { paneKey: PANE, wsl: true })
    const baseEvent = {
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      connectionId: null,
      hookEventName: 'SessionStart',
      payload: { agentType: 'claude' as const, state: 'done' as const, prompt: '' }
    }

    server.ingestRemote(
      { ...buildRelayHookEnvelope(baseEvent, 'claude'), isReplay: true },
      'wsl:Ubuntu'
    )
    server.ingestRemote(buildRelayHookEnvelope(baseEvent, 'claude'), 'ssh:remote-1')
    expect(eventsNamed('agent_hook_first_heard')).toEqual([])

    server.ingestRemote(buildRelayHookEnvelope(baseEvent, 'claude'), 'wsl:Ubuntu')
    server.ingestRemote(buildRelayHookEnvelope(baseEvent, 'claude'), 'wsl:Ubuntu')
    expect(eventsNamed('agent_hook_first_heard')).toEqual([
      expect.objectContaining({
        agent: 'claude',
        host: 'wsl',
        hook_profile: 'new',
        first_run: 'yes'
      })
    ])
  })

  it('does not count spool replay, and reports first_run unknown after restart', async () => {
    const store1 = createTestStore(makeTempDir('orca-hook-restart-'), {
      savedState: serializedProfile({
        settings: {
          agentStatusHooksEnabled: true,
          agentHookAdmission: { version: 3, phase: 'awaiting_launch' }
        }
      })
    })
    await startTelemetry(store1)
    spawnTerminalAgent(store1, { paneKey: PANE })
    const savedAfterStart = JSON.stringify({
      ...getDefaultPersistedState('/home'),
      settings: store1.getSettings(),
      onboarding: store1.getOnboarding()
    })

    captured.length = 0
    const store2 = createTestStore(makeTempDir('orca-hook-restart-2-'), {
      savedState: savedAfterStart
    })
    await startTelemetry(store2)

    const spoolRoot = makeTempDir('orca-hook-spool-')
    const spoolDir = join(spoolRoot, 'agent-hooks', 'spool')
    mkdirSync(spoolDir, { recursive: true })
    writeFileSync(
      join(spoolDir, 'pane.jsonl'),
      `${JSON.stringify({
        source: 'claude',
        paneKey: PANE,
        tabId: 'tab-1',
        worktreeId: 'wt-1',
        receivedAt: Date.now(),
        payload: {
          hook_event_name: 'SessionStart',
          source: 'startup',
          session_id: 's-replay'
        }
      })}\n`
    )
    const server = await createServer(spoolRoot)
    await server.whenRestoredOwnersChecked()
    expect(server.getStatusSnapshotForPane(PANE)).toHaveLength(1)
    expect(eventsNamed('agent_hook_first_heard')).toEqual([])

    const liveRes = await postHookEvent(
      server,
      buildBody({ hook_event_name: 'UserPromptSubmit', session_id: 's-replay', prompt: 'hello' }),
      '/hook/claude'
    )
    expect(liveRes.status).toBe(204)
    expect(eventsNamed('agent_hook_first_heard')).toEqual([
      expect.objectContaining({
        agent: 'claude',
        host: 'local',
        hook_profile: 'new',
        first_run: 'unknown'
      })
    ])
  })

  it('sends nothing and persists no milestones when opted out, then records after opt-in', async () => {
    const store = createTestStore(makeTempDir('orca-hook-optout-'), {
      savedState: serializedProfile({
        settings: {
          agentStatusHooksEnabled: true,
          agentHookAdmission: { version: 3, phase: 'awaiting_launch' },
          telemetry: {
            optedIn: false,
            installId: '11111111-1111-4111-8111-111111111111',
            existedBeforeTelemetryRelease: false
          }
        }
      })
    })
    await startTelemetry(store)
    const server = await createServer()

    spawnTerminalAgent(store, { paneKey: PANE })
    await postHookEvent(
      server,
      buildBody({ hook_event_name: 'SessionStart', source: 'startup', session_id: 's-optout' }),
      '/hook/claude'
    )
    expect(captured).toEqual([])
    expect(store.getSettings().telemetry?.agentHookMilestones).toBeUndefined()

    await setOptIn('settings', true)
    await postHookEvent(
      server,
      buildBody({ hook_event_name: 'UserPromptSubmit', session_id: 's-optout', prompt: 'hi' }),
      '/hook/claude'
    )
    expect(eventsNamed('agent_hook_first_heard')).toEqual([
      expect.objectContaining({ agent: 'claude', host: 'local', hook_profile: 'new' })
    ])
  })
})

describe('seeded new and existing profiles through check, setup, app_opened, and IPC guard', () => {
  it('records agent_hook_first_start for every check outcome and skips existing profiles and serve mode', async () => {
    const runCheck = async (
      profileBornThisLoad: boolean,
      options: Parameters<typeof startAgentHookBirthProof>[1]
    ) => {
      captured.length = 0
      const store = createTestStore(makeTempDir('orca-first-start-'), {
        savedState: profileBornThisLoad ? undefined : serializedProfile({})
      })
      await startTelemetry(store)
      await startAgentHookBirthProof(store, { active: true, isServeMode: false, ...options })
      return eventsNamed('agent_hook_first_start')
    }

    expect(
      await runCheck(true, { rootTrace: 'absent', readFootprint: async () => 'absent' })
    ).toEqual([expect.objectContaining({ result: 'new', reason: 'clean' })])
    expect(await runCheck(true, { rootTrace: 'present' })).toEqual([
      expect.objectContaining({ result: 'existing', reason: 'orca_trace' })
    ])
    expect(await runCheck(true, { rootTrace: 'unknown' })).toEqual([
      expect.objectContaining({ result: 'unknown', reason: 'trace_unknown' })
    ])
    expect(
      await runCheck(true, { rootTrace: 'absent', readFootprint: async () => 'present' })
    ).toEqual([expect.objectContaining({ result: 'existing', reason: 'hooks_found' })])
    expect(
      await runCheck(true, { rootTrace: 'absent', readFootprint: async () => 'unknown' })
    ).toEqual([expect.objectContaining({ result: 'unknown', reason: 'unreadable' })])
    expect(
      await runCheck(true, { rootTrace: 'absent', waitMs: 0, readFootprint: async () => 'absent' })
    ).toEqual([expect.objectContaining({ result: 'unknown', reason: 'timeout' })])
    expect(await runCheck(false, { rootTrace: 'absent' })).toEqual([])
    expect(await runCheck(true, { rootTrace: 'absent', isServeMode: true })).toEqual([])
  })

  it.each([
    {
      name: 'Chat',
      surface: 'chat' as const,
      outcome: 'completed' as const,
      hooks: 'off' as const
    },
    {
      name: 'Terminal',
      surface: 'terminal' as const,
      outcome: 'completed' as const,
      hooks: 'on' as const
    },
    {
      name: 'Set up later',
      surface: 'chat' as const,
      outcome: 'completed' as const,
      hooks: 'off' as const
    },
    {
      name: 'Skipped',
      surface: 'terminal' as const,
      outcome: 'dismissed' as const,
      hooks: 'on' as const
    }
  ])(
    'records setup_ended and app_opened for new profile ($name) and ignores Help replay',
    async ({ surface, outcome, hooks }) => {
      const store = createTestStore(makeTempDir('orca-setup-ended-'))
      await startTelemetry(store)
      await startAgentHookBirthProof(store, {
        active: true,
        isServeMode: false,
        rootTrace: 'absent',
        readFootprint: async () => 'absent'
      })
      registerOnboardingHandlers(store, ipcRegistrar)
      store.updateSettings({ agentDefaultSurface: surface })

      const updateOnboarding = ipcHandlers.get('onboarding:update')!
      updateOnboarding({} as never, { closedAt: Date.now(), outcome })
      await vi.waitFor(() => {
        expect(eventsNamed('agent_hook_setup_ended')).toHaveLength(1)
      })
      expect(eventsNamed('agent_hook_setup_ended')).toEqual([
        expect.objectContaining({ outcome, surface, hooks })
      ])

      updateOnboarding({} as never, { closedAt: null, outcome: null })
      updateOnboarding({} as never, { closedAt: Date.now(), outcome: 'completed' })
      await flushMicrotasks()
      expect(eventsNamed('agent_hook_setup_ended')).toHaveLength(1)

      trackAppOpenedOnce()
      await vi.waitFor(() => {
        expect(eventsNamed('app_opened')).toHaveLength(1)
      })
      expect(eventsNamed('app_opened')).toEqual([
        expect.objectContaining({ hook_profile: 'new', hooks, surface })
      ])
    }
  )

  it('records undecided on failed decision save, and skips setup_ended on existing profile replay', async () => {
    let failWrites = false
    const store = createTestStore(makeTempDir('orca-setup-fail-'), {
      writeDomains: async () => {
        if (failWrites) {
          throw new Error('disk full')
        }
      }
    })
    await startTelemetry(store)
    await startAgentHookBirthProof(store, {
      active: true,
      isServeMode: false,
      rootTrace: 'absent',
      readFootprint: async () => 'absent'
    })
    registerOnboardingHandlers(store, ipcRegistrar)
    store.updateSettings({ agentDefaultSurface: 'terminal' })
    failWrites = true

    ipcHandlers.get('onboarding:update')!({} as never, {
      closedAt: Date.now(),
      outcome: 'completed'
    })
    await vi.waitFor(() => {
      expect(eventsNamed('agent_hook_setup_ended')).toHaveLength(1)
    })
    expect(eventsNamed('agent_hook_setup_ended')[0]).toMatchObject({
      outcome: 'completed',
      surface: 'terminal',
      hooks: 'undecided'
    })
    trackAppOpenedOnce()
    await flushMicrotasks()
    expect(eventsNamed('app_opened')[0]).toMatchObject({
      hook_profile: 'new',
      hooks: 'waiting',
      surface: 'terminal'
    })

    captured.length = 0
    ipcHandlers.clear()
    const existingStore = createTestStore(makeTempDir('orca-existing-replay-'), {
      savedState: serializedProfile({
        settings: { agentStatusHooksEnabled: true, agentDefaultSurface: 'terminal' }
      })
    })
    await startTelemetry(existingStore)
    registerOnboardingHandlers(existingStore, ipcRegistrar)
    const existingUpdate = ipcHandlers.get('onboarding:update')!
    existingUpdate({} as never, { closedAt: null, outcome: null })
    existingUpdate({} as never, { closedAt: Date.now(), outcome: 'completed' })
    await flushMicrotasks()
    expect(eventsNamed('agent_hook_setup_ended')).toEqual([])
    trackAppOpenedOnce()
    await flushMicrotasks()
    expect(eventsNamed('app_opened')[0]).toMatchObject({
      hook_profile: 'not_new',
      hooks: 'on',
      surface: 'terminal'
    })
  })

  it('blocks renderer IPC from forging main-only hook events and rejects open strings in schemas', async () => {
    const store = createTestStore(makeTempDir('orca-ipc-guard-'), {
      savedState: serializedProfile({})
    })
    await startTelemetry(store)
    registerTelemetryHandlers(store)
    const trackIpc = ipcHandlers.get('telemetry:track')!

    expect(
      trackIpc({} as never, 'agent_hook_first_start', { result: 'new', reason: 'clean' })
    ).toBe(false)
    expect(
      trackIpc({} as never, 'agent_hook_setup_ended', {
        outcome: 'completed',
        surface: 'terminal',
        hooks: 'on'
      })
    ).toBe(false)
    expect(
      trackIpc({} as never, 'agent_hook_first_heard', {
        agent: 'claude',
        host: 'local',
        hook_profile: 'new',
        first_run: 'yes'
      })
    ).toBe(false)
    expect(captured).toEqual([])

    expect(
      agentHookFirstStartSchema.safeParse({ result: 'new', reason: '/Users/secret' }).success
    ).toBe(false)
    expect(
      agentHookSetupEndedSchema.safeParse({ outcome: 'later', surface: 'terminal', hooks: 'on' })
        .success
    ).toBe(false)
    expect(
      agentHookFirstHeardSchema.safeParse({
        agent: 'claude-code',
        host: 'local',
        hook_profile: 'new',
        first_run: 'yes'
      }).success
    ).toBe(false)
    expect(
      agentHookFirstHeardSchema.safeParse({
        agent: 'claude',
        host: 'ssh',
        hook_profile: 'new',
        first_run: 'yes'
      }).success
    ).toBe(false)
    expect(
      appOpenedSchema.safeParse({ hook_profile: 'existing', hooks: 'on', surface: 'terminal' })
        .success
    ).toBe(false)
    expect(
      agentStartedSchema.safeParse({
        agent_kind: 'claude-code',
        launch_source: 'shortcut',
        request_kind: 'new',
        hook_setup: '/tmp/bad'
      }).success
    ).toBe(false)
  })
})
