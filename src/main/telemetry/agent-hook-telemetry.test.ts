import '../agent-hooks/server/testing/memory-agent-identity-store.test-fixture'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  agentHookFirstHeardSchema,
  agentHookSetupEndedSchema
} from '../../shared/telemetry/schemas/telemetry-agent-hook-event-schemas'
import * as tmuxProbe from '../../shared/agent-hook-listener/presence/tmux-host-attachment-probe'
import { buildRelayHookEnvelope } from '../../wsl-guest/agent-hooks/publication/agent-hook-envelope-build'
import { startAgentHookBirthProof } from '../agent-hooks/installation/agent-hook-birth-proof'
import * as hookStatusReport from '../agent-hooks/installation/managed-agent-hook-status-report'
import { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import {
  buildBody,
  GOOD_PANE,
  PANE,
  postHookEvent
} from '../agent-hooks/server/testing/server.test-fixtures'
import type { IpcHandleListener, IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { registerOnboardingHandlers } from '../ipc/onboarding'
import { registerTelemetryHandlers } from '../ipc/telemetry'
import { publishCommittedPtySpawn } from '../ipc/pty/spawn/spawn-commit-publication'
import type { PtySpawnCommitInput } from '../ipc/pty/spawn/spawn-commit-assembly'
import type { AsyncProfileStateAuthority } from '../persistence/loading-store/profile-writing/profile-state-authority'
import { Store } from '../persistence/loading-store/store'
import { firstHookHeardObserver } from './agent-hook-telemetry'
import { consumeBurstToken } from './burst-cap'
import {
  initTelemetry,
  onTelemetryAvailable,
  setOptIn,
  shutdownTelemetry,
  trackAppOpenedOnce
} from './client'

type Captured = { distinctId: string; event: string; properties: Record<string, unknown> }

const captured: Captured[] = []
const ipcHandlers = new Map<string, IpcHandleListener>()
let sinkInstances = 0
vi.hoisted(() =>
  Object.assign(globalThis, { ORCA_BUILD_IDENTITY: 'stable', ORCA_POSTHOG_WRITE_KEY: 'phc_test' })
)
const ipcRegistrar: IpcHandleRegistrar = {
  handle: (ch, fn) => void ipcHandlers.set(ch, fn)
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Onboarding and telemetry IPC handlers tested here ignore the invoke event parameter.
const dummyIpcEvent = {} as IpcMainInvokeEvent

class LocalSinkPostHog {
  optedOut = false
  constructor() {
    sinkInstances += 1
  }
  optOut = () => Promise.resolve(void (this.optedOut = true))
  optIn = () => Promise.resolve(void (this.optedOut = false))
  capture = (message: Captured) => void captured.push(message)
  on = () => () => {}
  flush = () => Promise.resolve()
  shutdown = () => Promise.resolve()
}

vi.mock('posthog-node', () => ({ PostHog: LocalSinkPostHog }))
vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: {
    handle: (ch: string, fn: IpcHandleListener) => ipcHandlers.set(ch, fn),
    on: () => {},
    off: () => {}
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
vi.mock('../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: vi.fn() }) }))

const tempDirs: string[] = []
const servers: AgentHookServer[] = []
const makeTempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

const INSTALL_ID = '11111111-1111-4111-8111-111111111111'
const CLOSED_AT = 1_700_000_000_000
const newTerminalSettings: Partial<GlobalSettings> = {
  agentStatusHooksEnabled: true,
  agentHookAdmission: { version: 3, phase: 'awaiting_launch' }
}

function createTestStore(opts: { savedState?: string; writeDomains?: () => Promise<void> } = {}) {
  const noop = async () => {}
  const write = opts.writeDomains ?? noop
  return new Store({
    dataFile: join(makeTempDir('orca-hook-'), 'orca-data.json'),
    skipLayoutOwnerLoadRepairs: true,
    profileStateAuthority: {
      asynchronous: true,
      readSerializedState: () => opts.savedState,
      assertWritable: () => {},
      abort: noop,
      assertCurrentRevision: noop,
      writeSerializedDomains: write,
      writeSerializedAutomationRuns: noop,
      writeAutomationRunsPatch: noop,
      writeSerializedState: write,
      writeCompleteSerializedDomains: write,
      quarantineDatabase: () => {
        throw new Error('unused')
      },
      close: noop
    } satisfies AsyncProfileStateAuthority
  })
}

function serializedProfile(settings: Partial<GlobalSettings> = {}): string {
  const base = getDefaultPersistedState('/home')
  return JSON.stringify({
    ...base,
    settings: {
      ...base.settings,
      telemetry: { optedIn: true, installId: INSTALL_ID, existedBeforeTelemetryRelease: false },
      ...settings
    },
    onboarding: { ...base.onboarding, closedAt: 1_700_000_000_000, outcome: 'completed' }
  })
}

async function startTelemetry(store: Store) {
  const before = sinkInstances
  initTelemetry(store, (start) => start())
  await vi.waitFor(() => expect(sinkInstances).toBeGreaterThan(before))
}

const eventsNamed = (name: string) =>
  captured.filter((e) => e.event === name).map((e) => e.properties)
const expectFirstHeard = (match: Record<string, unknown>) =>
  expect(eventsNamed('agent_hook_first_heard')).toEqual([expect.objectContaining(match)])
const flushMicrotasks = async () => {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

type SpawnOpts = {
  paneKey: string
  agentKind?: 'claude-code' | 'codex' | 'opencode' | 'aider'
  launchAgent?: 'claude' | 'codex' | 'opencode' | 'aider'
  connectionId?: string
  wsl?: boolean
}

function spawnTerminalAgent(store: Store, opts: SpawnOpts) {
  const agent = opts.launchAgent ?? 'claude'
  const [tabId, leafId = null] = opts.paneKey.split(':')
  const input = {
    state: {
      deps: { getSettings: () => store.getSettings(), sendPtySpawnedToRenderer: () => {} },
      args: {
        cols: 80,
        rows: 24,
        connectionId: opts.connectionId,
        worktreeId: 'wt-1',
        tabId,
        launchAgent: agent,
        telemetry: {
          agent_kind: opts.agentKind ?? 'claude-code',
          launch_source: 'tab_bar_quick_launch',
          request_kind: 'new'
        }
      },
      result: { id: `pty-${opts.paneKey}`, pid: 1234, isReattach: false },
      provider: {},
      cwd: '/repo',
      metadataLeafId: leafId,
      stablePaneOwner: null,
      isDaemonHostSpawn: false,
      codexResumeHomeSelected: false,
      selectedCodexHomePath: null,
      codexSelectionTarget: opts.wsl
        ? { runtime: 'wsl', wslDistro: 'Ubuntu' }
        : { runtime: 'host' },
      reattachedCodexHomeRoutes: new Map(),
      launchCommand: agent,
      preSpawnHiddenMarkId: null
    },
    seedPaneKey: opts.paneKey,
    registration: { worktreeId: 'wt-1', launchedAgent: agent, freshSpawn: true },
    paneKey: opts.paneKey,
    hiddenDelivery: 'runtime-owned',
    response: { id: `pty-${opts.paneKey}` }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Fixture populates every field read by publishCommittedPtySpawn and spawn-telemetry.
  publishCommittedPtySpawn(input as unknown as PtySpawnCommitInput)
}

async function createServer(endpointDir?: string) {
  const server = new AgentHookServer()
  servers.push(server)
  await server.start({
    env: 'production',
    userDataPath: endpointDir ?? makeTempDir('orca-hook-srv-'),
    statusHooksEnabled: true
  })
  return server
}

const postLocal = (
  server: AgentHookServer,
  payload: Record<string, unknown>,
  paneKey = PANE,
  route: '/hook/claude' | '/hook/opencode' = '/hook/claude'
) => postHookEvent(server, buildBody(payload, { paneKey, tabId: paneKey.split(':')[0] }), route)

async function startAndPostLocal(options: {
  settings?: Partial<GlobalSettings>
  spawns?: SpawnOpts[]
  hookPaneKey?: typeof PANE
  beforePost?: () => void
}) {
  captured.length = 0
  const store = createTestStore({
    savedState: serializedProfile(options.settings ?? newTerminalSettings)
  })
  await startTelemetry(store)
  const server = await createServer()
  for (const spawn of options.spawns ?? [{ paneKey: PANE }]) {
    spawnTerminalAgent(store, spawn)
  }
  options.beforePost?.()
  await postLocal(
    server,
    { hook_event_name: 'SessionStart', source: 'startup', session_id: 's1' },
    options.hookPaneKey ?? PANE
  )
  return { store, server }
}

const ENV_FLAGS =
  'DO_NOT_TRACK ORCA_TELEMETRY_DISABLED CI GITHUB_ACTIONS GITLAB_CI CIRCLECI TRAVIS BUILDKITE JENKINS_URL TEAMCITY_VERSION'.split(
    ' '
  )

beforeEach(() => {
  captured.length = 0
  ipcHandlers.clear()
  hookStatusReport.clearManagedAgentHookOutcomes()
  for (const key of ENV_FLAGS) {
    vi.stubEnv(key, '')
  }
})

afterEach(async () => {
  await shutdownTelemetry()
  while (servers.length > 0) {
    await servers.pop()?.stop()
  }
  hookStatusReport.clearManagedAgentHookOutcomes()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('hooks telemetry on the real hook server', () => {
  it('excludes unsupported agents, isolates enrichment errors, and counts first local hook once', async () => {
    hookStatusReport.recordManagedAgentHookOutcomes([
      {
        agent: 'claude',
        state: 'skipped',
        skipReason: 'cli_not_found',
        configPath: '',
        managedHooksPresent: false,
        detail: 'missing'
      }
    ])
    const { store, server } = await startAndPostLocal({
      spawns: [
        { paneKey: GOOD_PANE, agentKind: 'aider', launchAgent: 'aider' },
        { paneKey: PANE, agentKind: 'claude-code', launchAgent: 'claude' },
        { paneKey: GOOD_PANE, agentKind: 'codex', launchAgent: 'codex' },
        { paneKey: GOOD_PANE, connectionId: 'ssh:host-1' },
        { paneKey: GOOD_PANE, wsl: true }
      ]
    })
    const starts = eventsNamed('agent_started')
    expect(starts).toHaveLength(5)
    expect(starts[0]).not.toHaveProperty('hooks')
    expect(starts[1]).toMatchObject({
      agent_kind: 'claude-code',
      hook_profile: 'new',
      hooks: 'on',
      hook_setup: 'cli_not_found',
      host: 'local'
    })
    expect(starts[2]).toMatchObject({ agent_kind: 'codex', hook_setup: 'unknown', host: 'local' })
    expect(starts[3]).toMatchObject({ host: 'ssh', hook_setup: 'unknown' })
    expect(starts[4]).toMatchObject({ host: 'wsl', hook_setup: 'unknown' })
    expectFirstHeard({ agent: 'claude', host: 'local', hook_profile: 'new', first_run: 'yes' })
    expect(firstHookHeardObserver.onHook).toBeNull()
    expect(store.getSettings().telemetry?.agentHookMilestones).toEqual({
      firstTerminalStartSeen: true,
      firstHookHeard: true
    })

    await postLocal(server, { hook_event_name: 'UserPromptSubmit', session_id: 's1', prompt: 'hi' })
    expect(eventsNamed('agent_hook_first_heard')).toHaveLength(1)

    vi.spyOn(hookStatusReport, 'lastHookOutcome').mockImplementationOnce(() => {
      throw new Error('boom')
    })
    spawnTerminalAgent(store, { paneKey: PANE })
    expect(eventsNamed('agent_started').at(-1)).toMatchObject({
      backend: 'pty',
      agent_kind: 'claude-code'
    })
    expect(eventsNamed('agent_started').at(-1)).not.toHaveProperty('hook_setup')
  })

  it('marks different pane or different agent in same pane as no, and leaves rejected sends unpersisted', async () => {
    await startAndPostLocal({
      settings: { agentStatusHooksEnabled: true },
      spawns: [{ paneKey: PANE }],
      hookPaneKey: GOOD_PANE
    })
    expectFirstHeard({ agent: 'claude', host: 'local', hook_profile: 'not_new', first_run: 'no' })

    await startAndPostLocal({
      spawns: [{ paneKey: PANE, agentKind: 'codex', launchAgent: 'codex' }],
      hookPaneKey: PANE
    })
    expectFirstHeard({ agent: 'claude', host: 'local', hook_profile: 'new', first_run: 'no' })

    const { store } = await startAndPostLocal({
      beforePost: () => {
        for (let i = 0; i < 30; i += 1) {
          consumeBurstToken('agent_hook_first_heard')
        }
      }
    })
    expect(eventsNamed('agent_hook_first_heard')).toEqual([])
    expect(firstHookHeardObserver.onHook).toBeNull()
    expect(store.getSettings().telemetry?.agentHookMilestones).toEqual({
      firstTerminalStartSeen: true
    })
  })

  it('counts live tmux OpenCode and WSL relay hooks once and ignores replay and non-WSL relays', async () => {
    const store = createTestStore({ savedState: serializedProfile(newTerminalSettings) })
    await startTelemetry(store)
    const tmuxServer = await createServer()
    const scope = {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'wt-1',
      workspaceKind: 'folder'
    } as const
    tmuxServer.setTmuxManagedPtyResolver(async () => ({ pid: 42, incarnation: 'fixture', scope }))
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
    await postHookEvent(tmuxServer, post, '/hook/opencode')
    await postHookEvent(tmuxServer, post, '/hook/opencode')
    expectFirstHeard({ agent: 'opencode', host: 'local', hook_profile: 'new', first_run: 'yes' })

    captured.length = 0
    const wslStore = createTestStore({ savedState: serializedProfile(newTerminalSettings) })
    await startTelemetry(wslStore)
    const wslServer = await createServer()
    spawnTerminalAgent(wslStore, { paneKey: PANE, wsl: true })
    const baseEvent = {
      paneKey: PANE,
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      connectionId: null,
      hookEventName: 'SessionStart',
      payload: { agentType: 'claude' as const, state: 'done' as const, prompt: '' }
    }
    wslServer.ingestRemote(
      { ...buildRelayHookEnvelope(baseEvent, 'claude'), isReplay: true },
      'wsl:Ubuntu'
    )
    wslServer.ingestRemote(buildRelayHookEnvelope(baseEvent, 'claude'), 'ssh:remote-1')
    expect(eventsNamed('agent_hook_first_heard')).toEqual([])

    wslServer.ingestRemote(buildRelayHookEnvelope(baseEvent, 'claude'), 'wsl:Ubuntu')
    expect(firstHookHeardObserver.onHook).toBeNull()
    expectFirstHeard({ agent: 'claude', host: 'wsl', hook_profile: 'new', first_run: 'yes' })
  })

  it('ignores spool replay, reports unknown after restart, and respects opt-out/opt-in', async () => {
    const store1 = createTestStore({ savedState: serializedProfile(newTerminalSettings) })
    await startTelemetry(store1)
    spawnTerminalAgent(store1, { paneKey: PANE })
    const saved = JSON.stringify({
      ...getDefaultPersistedState('/home'),
      settings: store1.getSettings(),
      onboarding: store1.getOnboarding()
    })

    captured.length = 0
    await startTelemetry(createTestStore({ savedState: saved }))
    const spoolRoot = makeTempDir('orca-hook-spool-')
    mkdirSync(join(spoolRoot, 'agent-hooks', 'spool'), { recursive: true })
    // ast-grep-ignore: test-no-wall-clock -- the spool drops records older than a week by the real clock
    const receivedAt = Date.now()
    writeFileSync(
      join(spoolRoot, 'agent-hooks', 'spool', 'pane.jsonl'),
      `${JSON.stringify({ source: 'claude', paneKey: PANE, tabId: 'tab-1', worktreeId: 'wt-1', receivedAt, payload: { hook_event_name: 'SessionStart', source: 'startup', session_id: 's-r' } })}\n`
    )
    const server = await createServer(spoolRoot)
    await server.whenRestoredOwnersChecked()
    expect(eventsNamed('agent_hook_first_heard')).toEqual([])
    await postLocal(server, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 's-r',
      prompt: 'hi'
    })
    expectFirstHeard({ agent: 'claude', host: 'local', hook_profile: 'new', first_run: 'unknown' })

    captured.length = 0
    const optOut = createTestStore({
      savedState: serializedProfile({
        ...newTerminalSettings,
        telemetry: { optedIn: false, installId: INSTALL_ID, existedBeforeTelemetryRelease: false }
      })
    })
    await startTelemetry(optOut)
    expect(firstHookHeardObserver.onHook).toBeNull()
    spawnTerminalAgent(optOut, { paneKey: PANE })
    await postLocal(server, {
      hook_event_name: 'SessionStart',
      source: 'startup',
      session_id: 's-o'
    })
    expect(captured).toEqual([])
    expect(optOut.getSettings().telemetry?.agentHookMilestones).toBeUndefined()

    await setOptIn('settings', true)
    expect(firstHookHeardObserver.onHook).not.toBeNull()
    const optOutAgain = setOptIn('settings', false)
    expect(firstHookHeardObserver.onHook).toBeNull()
    await optOutAgain
    await postLocal(server, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 's-o',
      prompt: 'hi'
    })
    expect(eventsNamed('agent_hook_first_heard')).toEqual([])

    await setOptIn('settings', true)
    expect(firstHookHeardObserver.onHook).not.toBeNull()
    await postLocal(server, {
      hook_event_name: 'UserPromptSubmit',
      session_id: 's-o',
      prompt: 'hi'
    })
    expectFirstHeard({ agent: 'claude', host: 'local', hook_profile: 'new', first_run: 'unknown' })
  })

  it('clears the first-heard listener and isolates settings read errors at startup and notify', async () => {
    const store = createTestStore({ savedState: serializedProfile(newTerminalSettings) })
    const origGetSettings = store.getSettings.bind(store)
    let failSyncRead = true
    vi.spyOn(store, 'getSettings').mockImplementation(() => {
      if (failSyncRead && new Error('stack').stack?.includes('syncFirstHookHeardListener')) {
        throw new Error('observer settings')
      }
      return origGetSettings()
    })
    expect(() => initTelemetry(store, () => {})).not.toThrow()
    expect(firstHookHeardObserver.onHook).toBeNull()

    failSyncRead = false
    await startTelemetry(store)
    expect(firstHookHeardObserver.onHook).not.toBeNull()

    const laterListener = vi.fn()
    const stopLater = onTelemetryAvailable(laterListener)
    failSyncRead = true
    await setOptIn('settings', true)
    expect(firstHookHeardObserver.onHook).toBeNull()
    expect(laterListener).toHaveBeenCalledTimes(1)
    stopLater()
  })
})

describe('setup_ended check outcomes, pending app_opened, failed save, and IPC guard', () => {
  it.each([
    [
      'clean',
      { rootTrace: 'absent' as const, readFootprint: async () => 'absent' as const },
      'new',
      'clean'
    ],
    ['orca_trace', { rootTrace: 'present' as const }, 'existing', 'orca_trace'],
    ['trace_unknown', { rootTrace: 'unknown' as const }, 'unknown', 'trace_unknown'],
    [
      'hooks_found',
      { rootTrace: 'absent' as const, readFootprint: async () => 'present' as const },
      'existing',
      'hooks_found'
    ],
    [
      'unreadable',
      { rootTrace: 'absent' as const, readFootprint: async () => 'unknown' as const },
      'unknown',
      'unreadable'
    ],
    [
      'timeout',
      { rootTrace: 'absent' as const, waitMs: 0, readFootprint: async () => 'absent' as const },
      'unknown',
      'timeout'
    ],
    ['pending', null, 'pending', undefined]
  ])('records setup_ended check=%s', async (_label, options, check, check_reason) => {
    const store = createTestStore()
    await startTelemetry(store)
    if (options) {
      await startAgentHookBirthProof(store, { active: true, isServeMode: false, ...options })
    }
    registerOnboardingHandlers(store, ipcRegistrar)
    ipcHandlers.get('onboarding:update')!(dummyIpcEvent, {
      closedAt: CLOSED_AT,
      outcome: 'completed'
    })
    await vi.waitFor(() => expect(eventsNamed('agent_hook_setup_ended')).toHaveLength(1))
    expect(eventsNamed('agent_hook_setup_ended')[0]).toMatchObject(
      check_reason ? { check, check_reason } : { check }
    )
    if (!check_reason) {
      expect(eventsNamed('agent_hook_setup_ended')[0]).not.toHaveProperty('check_reason')
    }
  })

  it('omits hook_profile on pending app_opened, settles setup, and ignores Help replay', async () => {
    let releaseRead!: (v: 'absent') => void
    const store = createTestStore()
    await startTelemetry(store)
    const proof = startAgentHookBirthProof(store, {
      active: true,
      isServeMode: false,
      rootTrace: 'absent',
      readFootprint: () => new Promise<'absent'>((r) => (releaseRead = r))
    })
    trackAppOpenedOnce()
    await vi.waitFor(() => expect(eventsNamed('app_opened')).toHaveLength(1))
    expect(eventsNamed('app_opened')[0]).toMatchObject({ hooks: 'waiting', surface: 'terminal' })
    expect(eventsNamed('app_opened')[0]).not.toHaveProperty('hook_profile')

    registerOnboardingHandlers(store, ipcRegistrar)
    store.updateSettings({ agentDefaultSurface: 'chat' })
    const update = ipcHandlers.get('onboarding:update')!
    update(dummyIpcEvent, { closedAt: CLOSED_AT, outcome: 'completed' })
    releaseRead('absent')
    await proof
    await vi.waitFor(() => expect(eventsNamed('agent_hook_setup_ended')).toHaveLength(1))
    expect(eventsNamed('agent_hook_setup_ended')[0]).toMatchObject({
      outcome: 'completed',
      surface: 'chat',
      hooks: 'off',
      check: 'new',
      check_reason: 'clean'
    })
    update(dummyIpcEvent, { closedAt: null, outcome: null })
    update(dummyIpcEvent, { closedAt: CLOSED_AT + 1, outcome: 'completed' })
    await flushMicrotasks()
    expect(eventsNamed('agent_hook_setup_ended')).toHaveLength(1)
  })

  it('records undecided on failed decision save and skips setup_ended on existing profile replay', async () => {
    let failWrites = false
    const store = createTestStore({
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
    failWrites = true
    ipcHandlers.get('onboarding:update')!(dummyIpcEvent, {
      closedAt: CLOSED_AT,
      outcome: 'dismissed'
    })
    await vi.waitFor(() => expect(eventsNamed('agent_hook_setup_ended')).toHaveLength(1))
    expect(eventsNamed('agent_hook_setup_ended')[0]).toMatchObject({
      outcome: 'dismissed',
      surface: 'terminal',
      hooks: 'undecided',
      check: 'new',
      check_reason: 'clean'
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
    const existing = createTestStore({
      savedState: serializedProfile({ agentStatusHooksEnabled: true })
    })
    await startTelemetry(existing)
    registerOnboardingHandlers(existing, ipcRegistrar)
    ipcHandlers.get('onboarding:update')!(dummyIpcEvent, { closedAt: null, outcome: null })
    ipcHandlers.get('onboarding:update')!(dummyIpcEvent, {
      closedAt: CLOSED_AT + 1,
      outcome: 'completed'
    })
    await flushMicrotasks()
    expect(eventsNamed('agent_hook_setup_ended')).toEqual([])
  })

  it('blocks renderer IPC forgery for main-only events and rejects private fields in schemas', async () => {
    const store = createTestStore({ savedState: serializedProfile() })
    await startTelemetry(store)
    registerTelemetryHandlers(store)
    const trackIpc = ipcHandlers.get('telemetry:track')!
    const forged: [string, Record<string, unknown>][] = [
      [
        'agent_started',
        {
          semantics_version: 2,
          backend: 'pty',
          agent_kind: 'claude-code',
          launch_source: 'tab_bar_quick_launch',
          request_kind: 'new',
          hooks: 'on'
        }
      ],
      [
        'agent_hook_setup_ended',
        {
          outcome: 'completed',
          surface: 'terminal',
          hooks: 'on',
          check: 'new',
          check_reason: 'clean'
        }
      ],
      [
        'agent_hook_first_heard',
        { agent: 'claude', host: 'local', hook_profile: 'new', first_run: 'yes' }
      ]
    ]
    for (const [name, props] of forged) {
      expect(trackIpc(dummyIpcEvent, name, props)).toBe(false)
    }
    expect(captured).toEqual([])
    expect(agentHookSetupEndedSchema.safeParse(forged[1][1]).success).toBe(true)
    expect(
      agentHookFirstHeardSchema.safeParse({ ...forged[2][1], pane: '/Users/secret' }).success
    ).toBe(false)
  })
})
