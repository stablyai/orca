import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import { ORCA_SERVE_DESKTOP_PROFILE_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { MANAGED_AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { RuntimeClientEventStreamMessage } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import { claudeHookService } from '../../claude/hook-service'
import { hasPriorManagedHookConfiguration } from '../../claude/hooks/prior-managed-hook-configuration'
import { startOrcadManagedAgentHooks } from '../../orcad/host-runtime/orcad-managed-agent-hooks'
import { createOrcadRuntimeRpcServer } from '../../orcad/host-runtime/orcad-runtime-rpc'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { WebSocketTransport } from '../../runtime/rpc/transports/websocket/ws-transport'
import { startHostManagedAgentHooks } from './managed-agent-hook-startup'

// Vitest has no built worker entry. Run the worker's actual disk readers in-process.
vi.mock(
  '../../codex/trust/project-trust/codex-project-trust-worker-client',
  async (importOriginal) => {
    const { readAgentHookStatusesHere } = await import('./managed-agent-hook-worker-status')
    return {
      ...(await importOriginal<object>()),
      readAgentHookStatusesOffMain: async (agents: AgentHookTarget[]) =>
        readAgentHookStatusesHere(agents),
      readCodexHookStatusOffMain: async () => readAgentHookStatusesHere(['codex'])[0]
    }
  }
)

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  } finally {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  }
})

it.each([
  { mode: 'desktop', forwarded: true },
  { mode: 'Electron serve', forwarded: false },
  { mode: 'orcad serve', forwarded: false },
  { mode: 'orcad serve', forwarded: true }
] as const)(
  'remote pairing enables undecided hooks on $mode (forwarded: $forwarded)',
  async ({ mode, forwarded }) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-remote-hooks-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const home = join(dir, 'home')
    const profile = join(dir, 'profile')
    const claudeConfig = join(home, '.claude')
    const configFile = join(claudeConfig, 'settings.json')
    await mkdir(claudeConfig, { recursive: true })
    await mkdir(profile)
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    vi.stubEnv('CODEX_HOME', join(home, '.codex'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', claudeConfig)
    vi.stubEnv('GROK_HOME', join(home, '.grok'))
    vi.stubEnv('KIRO_HOME', join(home, '.kiro'))
    const userConfig = { permissions: { allow: ['Read'] } }
    await writeFile(configFile, JSON.stringify(userConfig))

    let settings: GlobalSettings = {
      ...getDefaultSettings(home),
      agentCmdOverrides: { claude: `"${process.execPath}"` },
      agentHookConsent: { codex: 'declined' },
      disabledTuiAgents: MANAGED_AGENT_HOOK_TARGETS.filter(({ agent }) => agent !== 'claude').map(
        ({ tuiAgent }) => tuiAgent
      ),
      claudeSubagentNavigationEnabled: false
    }
    let stopping = false
    const store = {
      getSettings: () => settings,
      updateSettings: (updates: Partial<GlobalSettings>) => {
        settings = { ...settings, ...updates }
        return settings
      },
      onSettingsChanged: () => () => {}
    }
    const runtime = new OrcaRuntimeService(partialRuntimeStore(store))
    let server: OrcaRuntimeRpcServer
    if (mode === 'orcad serve') {
      vi.stubEnv(ORCA_SERVE_DESKTOP_PROFILE_ENV, '1')
      const hooks = startOrcadManagedAgentHooks(
        store,
        () => {},
        (cleanup: BackendServiceCleanup) => cleanups.push(() => cleanup({ failed: false }))
      )
      server = createOrcadRuntimeRpcServer(
        runtime,
        profile,
        { port: 0, pairingAddress: forwarded ? '127.0.0.1' : undefined },
        '127.0.0.1',
        hooks.onRemoteRuntimeClientReady
      )
    } else {
      const installRemoteHooks = startHostManagedAgentHooks(store, {
        isQuitting: () => stopping,
        shouldHydrateShellPath: false
      })
      server = new OrcaRuntimeRpcServer({
        runtime,
        userDataPath: profile,
        enableWebSocket: true,
        wsPort: 0,
        exposeNetworkByDefault: mode === 'Electron serve',
        onRemoteRuntimeClientReady: installRemoteHooks && {
          notify: installRemoteHooks,
          includeForwardedPairings: forwarded
        }
      })
    }
    cleanups.push(() => {
      stopping = true
      return server.stop()
    })
    await server.start()
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Local',
      reach: forwarded ? 'this-computer' : 'network'
    })
    if (!offer.available) {
      throw new Error('Pairing unavailable')
    }
    const local = new RemoteRuntimeSharedControlConnection(
      pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!)
    )
    cleanups.push(() => local.close())
    expect((await local.request('status.get', { probe: true }, 5000)).ok).toBe(true)
    await setImmediate()
    expect(settings.agentHookConsent).toEqual({ codex: 'declined' })
    expect(JSON.parse(await readFile(configFile, 'utf8'))).toEqual(userConfig)

    if (!forwarded) {
      // Represent an off-computer client without binding a test listener to the LAN.
      vi.spyOn(WebSocketTransport.prototype, 'peerSourceOf').mockReturnValue({
        transport: 'direct',
        sourceClass: 'private',
        offComputer: true
      })
    }
    const remoteOffer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Remote',
      reach: 'network'
    })
    if (!remoteOffer.available) {
      throw new Error('Remote pairing unavailable')
    }
    // A forwarded network pairing arrives over the same real loopback listener as a local pairing.
    const remote = new RemoteRuntimeSharedControlConnection(
      pairedRuntimeConnectionFromOffer(parsePairingCode(remoteOffer.pairingUrl)!)
    )
    cleanups.push(() => remote.close())
    expect((await remote.request('status.get', { probe: true }, 5000)).ok).toBe(true)
    const notices: Extract<RuntimeClientEventStreamMessage, { type: 'remoteAgentHooksAdded' }>[] =
      []
    await remote.subscribe<RuntimeClientEventStreamMessage>(
      'runtime.clientEvents.subscribe',
      undefined,
      5000,
      {
        onResponse: (response) => {
          if (response.ok && response.result.type === 'remoteAgentHooksAdded') {
            notices.push(response.result)
          }
        },
        onError: () => {}
      }
    )
    await vi.waitFor(async () => {
      const config = await readFile(configFile, 'utf8')
      expect(JSON.parse(config)).toMatchObject(userConfig)
      expect(config).toContain('claude-hook')
    }, 10000)
    expect(settings.agentHookConsent).toMatchObject({ claude: 'granted', codex: 'declined' })
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0].agents).toEqual(['claude'])

    if (mode === 'desktop') {
      const stale = await remote.request(
        'agentHooks.decide',
        {
          agent: 'claude',
          decision: 'declined',
          undoInstallId: 'b01c09b7-f73c-4b49-93d8-6f1ad25f0d22'
        },
        5000
      )
      expect(stale).toMatchObject({ ok: true, result: { statuses: [] } })
      expect(settings.agentHookConsent?.claude).toBe('granted')
      expect(await readFile(configFile, 'utf8')).toContain('claude-hook')
      const decline = await remote.request(
        'agentHooks.decide',
        { agent: 'claude', decision: 'declined', undoInstallId: notices[0].installId },
        5000
      )
      expect(decline.ok).toBe(true)
      expect(settings.agentHookConsent).toMatchObject({ claude: 'declined', codex: 'declined' })
      const configAfterUndo = await readFile(configFile, 'utf8')
      expect(JSON.parse(configAfterUndo)).toMatchObject(userConfig)
      expect(configAfterUndo).not.toContain('claude-hook')
    }
  }
)

it('detects existing Claude account hooks when the default config is empty', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-prior-remote-hooks-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const home = join(dir, 'home')
  const userData = join(dir, 'profile')
  const account = join(userData, 'claude-profiles', 'fixture', 'home')
  await mkdir(account, { recursive: true })
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'))
  installFakeAppEnvironment({ getPath: (name) => (name === 'userData' ? userData : home) })

  expect(await hasPriorManagedHookConfiguration('claude')).toBe(false)
  expect(claudeHookService.install({ configDir: account }).managedHooksPresent).toBe(true)
  expect(claudeHookService.getStatus().managedHooksPresent).toBe(false)
  expect(await hasPriorManagedHookConfiguration('claude')).toBe(true)
})
