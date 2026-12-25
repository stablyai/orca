import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE } from '../runtime/rpc/callers/rpc-caller-scope'

type CapturedMessage = {
  distinctId: string
  event: string
  properties: Record<string, unknown>
}

const fakeInstances: FakePostHog[] = []
const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
let applyHookControl = vi.fn<(...args: unknown[]) => Promise<never[]>>(async () => [])
let throwOnCapture = false

class FakePostHog {
  optedOut = false
  captured: CapturedMessage[] = []

  constructor() {
    fakeInstances.push(this)
  }

  optOut(): Promise<void> {
    this.optedOut = true
    return Promise.resolve()
  }

  optIn(): Promise<void> {
    this.optedOut = false
    return Promise.resolve()
  }

  capture(message: CapturedMessage): void {
    if (throwOnCapture) {
      throw new Error('sink unavailable')
    }
    this.captured.push(message)
  }

  on(): () => void {
    return () => {}
  }

  flush(): Promise<void> {
    return Promise.resolve()
  }

  shutdown(): Promise<void> {
    return Promise.resolve()
  }
}

vi.mock('posthog-node', () => ({ PostHog: FakePostHog }))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: vi.fn() })
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/orca-test-userdata' },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler)
    },
    on: () => {},
    off: () => {}
  }
}))

vi.mock('../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn(async () => {}) })
}))

vi.mock('../agent-hooks/installation/managed-agent-hook-controls', () => ({
  applyAgentStatusHooksEnabled: (...args: unknown[]) => applyHookControl(...args),
  installManagedAgentHooks: vi.fn(async () => []),
  removeManagedAgentHooks: vi.fn(async () => []),
  getManagedAgentHookStatuses: vi.fn(async () => [])
}))

let tempDir: string | null = null
let closeStores: (() => Promise<void>) | null = null

async function openTelemetryStore(settings: Partial<GlobalSettings> & { optedIn?: boolean }) {
  const harness = await import('../persistence/persistence-test-harness')
  tempDir = mkdtempSync(join(tmpdir(), 'orca-hook-telemetry-'))
  harness.testState.dir = tempDir
  closeStores = harness.closeTestStores
  const store = harness.createStore()
  const { optedIn = true, ...rest } = settings
  store.updateSettings({
    ...rest,
    telemetry: {
      optedIn,
      installId: '11111111-1111-4111-8111-111111111111',
      existedBeforeTelemetryRelease: false
    }
  })
  const client = await import('./client')
  client.initTelemetry(store, (start) => start())
  await vi.waitFor(() => expect(fakeInstances.length).toBeGreaterThan(0))
  return { store, client }
}

function capturedEvents(): { event: string; props: Record<string, unknown> }[] {
  return fakeInstances.flatMap((instance) =>
    instance.captured.map(({ event, properties }) => {
      const {
        app_version: _v,
        platform: _p,
        arch: _a,
        os_release: _o,
        install_id: _i,
        session_id: _s,
        orca_channel: _c,
        $process_person_profile: _pp,
        ...rest
      } = properties
      return { event, props: rest }
    })
  )
}

const CLEAR_ENV_VARS = [
  'ORCA_TELEMETRY_DISABLED',
  'DO_NOT_TRACK',
  'CI',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'CIRCLECI',
  'TRAVIS',
  'BUILDKITE',
  'JENKINS_URL',
  'TEAMCITY_VERSION'
] as const

beforeEach(() => {
  vi.resetModules()
  fakeInstances.length = 0
  ipcHandlers.clear()
  applyHookControl = vi.fn(async () => [])
  throwOnCapture = false
  tempDir = null
  closeStores = null
  vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
  vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_local_sink')
  for (const envVar of CLEAR_ENV_VARS) {
    vi.stubEnv(envVar, '')
  }
})

afterEach(async () => {
  const client = await import('./client')
  await client.shutdownTelemetry()
  client._setStoreForTests(null)
  await closeStores?.()
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
  }
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('agent hook controls telemetry', () => {
  it('enforces the main-only rule on renderer IPC, validates notices, and respects opt-out', async () => {
    const { store, client } = await openTelemetryStore({ agentStatusHooksEnabled: true })
    const { registerTelemetryHandlers } = await import('../ipc/telemetry')
    registerTelemetryHandlers(store)
    const trackHandler = ipcHandlers.get('telemetry:track')!
    const fakeEvent = { sender: { id: 1 } }

    expect(
      trackHandler(fakeEvent, 'agent_hook_notice', {
        action: 'shown',
        source: 'first_launch',
        agent: 'claude'
      })
    ).toBe(true)
    expect(
      trackHandler(fakeEvent, 'agent_hook_notice', {
        action: 'shown',
        source: 'first_launch',
        agent: '/Users/alice/.claude/settings.json'
      })
    ).toBe(false)

    // agent_hook_setting_changed is main-owned; renderer IPC cannot emit any source.
    for (const source of ['desktop', 'command_line', 'paired']) {
      expect(
        trackHandler(fakeEvent, 'agent_hook_setting_changed', {
          target: 'all',
          enabled: false,
          source
        })
      ).toBe(false)
    }

    // Opted-out installs emit nothing from renderer IPC or main saves.
    store.updateSettings({
      telemetry: { ...store.getSettings().telemetry!, optedIn: false }
    })
    client._setStoreForTests(store)
    expect(
      trackHandler(fakeEvent, 'agent_hook_notice', {
        action: 'got_it',
        source: 'switched_to_terminal'
      })
    ).toBe(false)
    const { handleSettingsSet } = await import('../ipc/settings/settings-set-handler')
    await handleSettingsSet(store, undefined, fakeEvent, { agentStatusHooksEnabled: false })

    expect(capturedEvents()).toEqual([
      {
        event: 'agent_hook_notice',
        props: { action: 'shown', source: 'first_launch', agent: 'claude' }
      }
    ])
  })

  it('tracks committed master changes once across overlapping writes, resets, RPC callers, and tracking errors', async () => {
    const { store } = await openTelemetryStore({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['claude'] }
    })
    const [
      { handleSettingsSet },
      { OrcaRuntimeService },
      { RpcDispatcher },
      { CLIENT_UI_METHODS }
    ] = await Promise.all([
      import('../ipc/settings/settings-set-handler'),
      import('../runtime/orca-runtime'),
      import('../runtime/rpc/dispatcher'),
      import('../runtime/rpc/methods/client-state/client-ui')
    ])
    const fakeEvent = { sender: { id: 1 } }

    // Master on that only resets a custom selection emits nothing.
    await handleSettingsSet(store, undefined, fakeEvent, { agentStatusHooksEnabled: true })
    expect(store.getSettings().agentHookAdmission).toEqual({ version: 3, phase: 'settled' })
    expect(capturedEvents()).toEqual([])

    // Two overlapping desktop off writes record a single change.
    await Promise.all([
      handleSettingsSet(store, undefined, fakeEvent, { agentStatusHooksEnabled: false }),
      handleSettingsSet(store, undefined, fakeEvent, { agentStatusHooksEnabled: false })
    ])

    // Overlapping CLI on and paired off while the first hook install is slow keep both changes.
    const slowInstall = Promise.withResolvers<never[]>()
    applyHookControl = vi.fn(() => slowInstall.promise)
    const dispatcher = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: CLIENT_UI_METHODS
    })
    const cliOn = dispatcher.dispatch(
      {
        id: 'cli-on',
        authToken: 'test',
        method: 'settings.update',
        params: { agentStatusHooksEnabled: true }
      },
      { caller: LOCAL_CLI_RPC_CALLER, callerScope: OWNER_RPC_CALLER_SCOPE }
    )
    const pairedOff = dispatcher.dispatch(
      {
        id: 'paired-off',
        authToken: 'test',
        method: 'settings.update',
        params: { agentStatusHooksEnabled: false }
      },
      {
        callerScope: { kind: 'runtime-paired', grants: [] },
        pairedDeviceId: 'device-1',
        clientKind: 'runtime'
      }
    )
    await vi.waitFor(() => expect(applyHookControl).toHaveBeenCalledTimes(2))
    slowInstall.resolve([])
    expect((await cliOn).ok).toBe(true)
    expect((await pairedOff).ok).toBe(true)

    // Tracking errors never fail a committed save.
    throwOnCapture = true
    applyHookControl = vi.fn(async () => [])
    await expect(
      handleSettingsSet(store, undefined, fakeEvent, { agentStatusHooksEnabled: true })
    ).resolves.toMatchObject({ result: { agentStatusHooksEnabled: true } })
    throwOnCapture = false

    // A failed save emits nothing.
    await store.freezeWritesAsync()
    await expect(
      handleSettingsSet(store, undefined, fakeEvent, { agentStatusHooksEnabled: false })
    ).rejects.toThrow()

    expect(capturedEvents()).toEqual([
      {
        event: 'agent_hook_setting_changed',
        props: { target: 'all', enabled: false, source: 'desktop' }
      },
      {
        event: 'agent_hook_setting_changed',
        props: { target: 'all', enabled: true, source: 'command_line' }
      },
      {
        event: 'agent_hook_setting_changed',
        props: { target: 'all', enabled: false, source: 'paired' }
      }
    ])
  })

  it('tracks committed row deltas only, skipping repairs, saved retries, duplicates, and stale unsaved retries', async () => {
    const { store } = await openTelemetryStore({
      agentStatusHooksEnabled: true,
      agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['claude', 'codex'] }
    })
    const [{ setAgentHookRow }, { handleSettingsSet }] = await Promise.all([
      import('../agent-hooks/installation/agent-hook-enable-result'),
      import('../ipc/settings/settings-set-handler')
    ])

    // Repairs (already selected on, or already unselected off) and saved retries emit nothing.
    await setAgentHookRow(store, { agents: ['codex'], enabled: true })
    await setAgentHookRow(store, { agents: ['gemini'], enabled: false })
    await setAgentHookRow(store, { agents: ['codex'], enabled: false, retry: 'saved' })
    expect(capturedEvents()).toEqual([])

    // Overlapping row toggles emit once for the real selection delta.
    await Promise.all([
      setAgentHookRow(store, { agents: ['codex'], enabled: false }),
      setAgentHookRow(store, { agents: ['codex'], enabled: false })
    ])

    // An unsaved retry that commits records one event.
    await setAgentHookRow(store, { agents: ['claude'], enabled: false, retry: 'unsaved' })

    // After master off, an unsaved retry is filtered to zero agents and emits nothing.
    await handleSettingsSet(
      store,
      undefined,
      { sender: { id: 1 } },
      {
        agentStatusHooksEnabled: false
      }
    )
    await setAgentHookRow(store, { agents: ['gemini'], enabled: true, retry: 'unsaved' })

    expect(capturedEvents()).toEqual([
      {
        event: 'agent_hook_setting_changed',
        props: { target: 'agent', agent: 'codex', enabled: false, source: 'desktop' }
      },
      {
        event: 'agent_hook_setting_changed',
        props: { target: 'agent', agent: 'claude', enabled: false, source: 'desktop' }
      },
      {
        event: 'agent_hook_setting_changed',
        props: { target: 'all', enabled: false, source: 'desktop' }
      }
    ])
  })

  it('keeps back-to-back ordinary RPC saves ordered without extra reads', async () => {
    const { store } = await openTelemetryStore({ agentStatusHooksEnabled: true })
    const { RuntimeClientSettingsController } =
      await import('../runtime/client/settings/runtime-client-settings')
    const controller = new RuntimeClientSettingsController(store)
    const getSettings = vi.spyOn(store, 'getSettings')

    const first = controller.update({ defaultTuiAgent: 'codex' })
    expect(getSettings).toHaveBeenCalledTimes(2)
    const second = Promise.resolve().then(() => controller.update({ defaultTuiAgent: 'claude' }))
    const [firstReply, secondReply] = await Promise.all([first, second])

    expect(firstReply.defaultTuiAgent).toBe('codex')
    expect(secondReply.defaultTuiAgent).toBe('claude')
    expect(capturedEvents()).toEqual([])
  })
})
