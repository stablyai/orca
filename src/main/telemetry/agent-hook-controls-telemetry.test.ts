import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { Store } from '../persistence/loading-store/store'
import { LOCAL_CLI_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import { OWNER_RPC_CALLER_SCOPE } from '../runtime/rpc/callers/rpc-caller-scope'

type CapturedMessage = {
  distinctId: string
  event: string
  properties: Record<string, unknown>
}

const fakeInstances: FakePostHog[] = []
const ipcHandlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()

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

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', isPackaged: () => false }),
  hasAppEnvironment: () => true
}))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: vi.fn() })
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/orca-test-userdata' },
  BrowserWindow: { fromWebContents: () => null },
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler)
    }
  }
}))

vi.mock('../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: vi.fn(async () => {}) })
}))

vi.mock('../agent-hooks/installation/managed-agent-hook-controls', () => ({
  applyAgentStatusHooksEnabled: vi.fn(async () => []),
  installManagedAgentHooks: vi.fn(async () => []),
  removeManagedAgentHooks: vi.fn(async () => []),
  getManagedAgentHookStatuses: vi.fn(async () => [])
}))

function makeStore(options: {
  optedIn: boolean
  agentStatusHooksEnabled: boolean
  failSaves?: boolean
}): Store {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    agentStatusHooksEnabled: options.agentStatusHooksEnabled,
    telemetry: {
      optedIn: options.optedIn,
      installId: '11111111-1111-4111-8111-111111111111',
      existedBeforeTelemetryRelease: false
    }
  }
  return {
    getSettings: () => settings,
    updateSettings: (updates: Partial<GlobalSettings>) => {
      if (options.failSaves) {
        throw new Error('disk full')
      }
      settings = { ...settings, ...updates }
      return settings
    },
    updateSettingsAndFlush: async (updates: Partial<GlobalSettings>) => {
      if (options.failSaves) {
        throw new Error('disk full')
      }
      settings = { ...settings, ...updates }
      return settings
    },
    getRepos: () => [],
    getActivityBarPosition: () => 'left'
  } as unknown as Store
}

async function initClient(store: Store) {
  const client = await import('./client')
  client.initTelemetry(store, (start) => start())
  // Wait for deferred PostHog SDK load + replay into FakePostHog.
  await vi.waitFor(() => expect(fakeInstances.length).toBeGreaterThan(0))
  return client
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

beforeEach(() => {
  vi.resetModules()
  fakeInstances.length = 0
  ipcHandlers.clear()
  ;(globalThis as { ORCA_BUILD_IDENTITY?: string }).ORCA_BUILD_IDENTITY = 'stable'
  ;(globalThis as { ORCA_POSTHOG_WRITE_KEY?: string }).ORCA_POSTHOG_WRITE_KEY = 'phc_local_sink'
  delete process.env.ORCA_TELEMETRY_DISABLED
  delete process.env.DO_NOT_TRACK
  delete process.env.CI
})

afterEach(async () => {
  const client = await import('./client')
  await client.shutdownTelemetry()
  client._setStoreForTests(null)
  delete (globalThis as { ORCA_BUILD_IDENTITY?: string }).ORCA_BUILD_IDENTITY
  delete (globalThis as { ORCA_POSTHOG_WRITE_KEY?: string }).ORCA_POSTHOG_WRITE_KEY
})

describe('agent hook controls telemetry (IPC, schemas, CLI, and paired RPC)', () => {
  it('validates renderer notice and setting events over telemetry:track, blocks main-only sources and open strings, and respects opt-out', async () => {
    const store = makeStore({ optedIn: true, agentStatusHooksEnabled: true })
    await initClient(store)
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
        action: 'got_it',
        source: 'switched_to_terminal'
      })
    ).toBe(true)
    expect(
      trackHandler(fakeEvent, 'agent_hook_setting_changed', {
        target: 'all',
        enabled: false,
        source: 'notice'
      })
    ).toBe(true)
    expect(
      trackHandler(fakeEvent, 'agent_hook_setting_changed', {
        target: 'agent',
        agent: 'opencode',
        enabled: false,
        source: 'settings'
      })
    ).toBe(true)

    // Renderer cannot forge main-only sources, paths, unknown agents, or extra fields.
    expect(
      trackHandler(fakeEvent, 'agent_hook_setting_changed', {
        target: 'all',
        enabled: false,
        source: 'command_line'
      })
    ).toBe(false)
    expect(
      trackHandler(fakeEvent, 'agent_hook_setting_changed', {
        target: 'all',
        enabled: false,
        source: 'paired'
      })
    ).toBe(false)
    expect(
      trackHandler(fakeEvent, 'agent_hook_notice', {
        action: 'shown',
        source: 'first_launch',
        agent: '/Users/alice/.claude/settings.json'
      })
    ).toBe(false)
    expect(
      trackHandler(fakeEvent, 'agent_hook_setting_changed', {
        target: 'all',
        agent: 'claude',
        enabled: false,
        source: 'settings'
      })
    ).toBe(false)

    expect(capturedEvents()).toEqual([
      {
        event: 'agent_hook_notice',
        props: { action: 'shown', source: 'first_launch', agent: 'claude' }
      },
      {
        event: 'agent_hook_notice',
        props: { action: 'got_it', source: 'switched_to_terminal' }
      },
      {
        event: 'agent_hook_setting_changed',
        props: { target: 'all', enabled: false, source: 'notice' }
      },
      {
        event: 'agent_hook_setting_changed',
        props: { target: 'agent', agent: 'opencode', enabled: false, source: 'settings' }
      }
    ])

    // Opted-out installs emit nothing.
    const optedOutStore = makeStore({ optedIn: false, agentStatusHooksEnabled: true })
    const optedOutClient = await import('./client')
    optedOutClient._setStoreForTests(optedOutStore)
    expect(
      trackHandler(fakeEvent, 'agent_hook_notice', {
        action: 'shown',
        source: 'first_launch',
        agent: 'claude'
      })
    ).toBe(false)
    expect(capturedEvents()).toHaveLength(4)
  })

  it('records command_line changes from settings.update while Orca runs, paired changes, and skips no-ops and failed saves', async () => {
    const store = makeStore({ optedIn: true, agentStatusHooksEnabled: true })
    await initClient(store)
    const [{ OrcaRuntimeService }, { RpcDispatcher }, { CLIENT_UI_METHODS }] = await Promise.all([
      import('../runtime/orca-runtime'),
      import('../runtime/rpc/dispatcher'),
      import('../runtime/rpc/methods/client-state/client-ui')
    ])
    const runtime = new OrcaRuntimeService(store)
    const dispatcher = new RpcDispatcher({ runtime, methods: CLIENT_UI_METHODS })

    // Local CLI (`orca agent hooks off/on`) calls settings.update over the local runtime socket.
    const cliUpdate = (enabled: boolean) =>
      dispatcher.dispatch(
        {
          id: 'cli',
          authToken: 'test',
          method: 'settings.update',
          params: { agentStatusHooksEnabled: enabled }
        },
        { caller: LOCAL_CLI_RPC_CALLER, callerScope: OWNER_RPC_CALLER_SCOPE }
      )
    expect((await cliUpdate(false)).ok).toBe(true)
    // Repeat off is a no-op and emits nothing.
    expect((await cliUpdate(false)).ok).toBe(true)
    expect((await cliUpdate(true)).ok).toBe(true)

    // Paired client toggling over settings.update RPC.
    const pairedRes = await dispatcher.dispatch(
      {
        id: 'paired',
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
    expect(pairedRes.ok).toBe(true)

    // Failed save emits nothing.
    const failingStore = makeStore({
      optedIn: true,
      agentStatusHooksEnabled: true,
      failSaves: true
    })
    const failingDispatcher = new RpcDispatcher({
      runtime: new OrcaRuntimeService(failingStore),
      methods: CLIENT_UI_METHODS
    })
    const failedRes = await failingDispatcher.dispatch(
      {
        id: 'fail',
        authToken: 'test',
        method: 'settings.update',
        params: { agentStatusHooksEnabled: false }
      },
      { caller: LOCAL_CLI_RPC_CALLER, callerScope: OWNER_RPC_CALLER_SCOPE }
    )
    expect(failedRes.ok).toBe(false)

    expect(capturedEvents()).toEqual([
      {
        event: 'agent_hook_setting_changed',
        props: { target: 'all', enabled: false, source: 'command_line' }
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
})
