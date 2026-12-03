import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import { ORCA_SERVE_DESKTOP_PROFILE_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import { startOrcadManagedAgentHooks } from '../../orcad/host-runtime/orcad-managed-agent-hooks'
import { createOrcadRuntimeRpcServer } from '../../orcad/host-runtime/orcad-runtime-rpc'
import { Store } from '../../persistence/loading-store/store'
import { ProfileStateSqliteAuthority } from '../../persistence/profile-state/profile-state-sqlite-authority'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { WebSocketTransport } from '../../runtime/rpc/transports/websocket/ws-transport'
import { createAgentHookConsentService } from './agent-hook-consent-service'
import { startHostManagedAgentHooks } from './managed-agent-hook-startup'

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
  { mode: 'desktop', forwarded: true, dismissed: true },
  { mode: 'Electron serve', forwarded: false, dismissed: false },
  { mode: 'orcad serve', forwarded: false, dismissed: false },
  { mode: 'orcad serve', forwarded: true, dismissed: true }
] as const)(
  'remote pairing on $mode (forwarded: $forwarded, dismissed: $dismissed)',
  async ({ mode, forwarded, dismissed }) => {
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

    const dbPath = join(profile, 'profile-state.sqlite')
    function openStore() {
      const authority = new ProfileStateSqliteAuthority(dbPath, 'test')
      const store = new Store({
        dataFile: join(profile, 'orca-state.json'),
        profileStateAuthority: authority,
        initializeHomeWorkspace: false
      })
      cleanups.push(async () => {
        await store.freezeWritesAsync()
        authority.close()
      })
      return store
    }
    const initialStore = openStore()
    initialStore.updateSettings({
      agentCmdOverrides: {
        claude: `"${process.execPath}"`,
        'qwen-code': `"${process.execPath}"`
      },
      claudeSubagentNavigationEnabled: false
    })
    const consent = createAgentHookConsentService(initialStore, { shouldHydrateShellPath: false })
    await consent.decide(['codex'], 'declined')
    if (dismissed) {
      const automationList = initialStore.listAutomationsForScope()
      consent.dismiss('claude')
      expect(initialStore.listAutomationsForScope()).toBe(automationList)
    }
    await initialStore.flushPendingOrThrowAsync()
    await initialStore.freezeWritesAsync()
    const store = openStore()
    let stopping = false
    const runtime = new OrcaRuntimeService()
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
    expect(store.getSettings().agentHookConsent).toEqual({ codex: 'declined' })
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
    const secondOffer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Second remote',
      reach: 'network'
    })
    if (!secondOffer.available) {
      throw new Error('Second remote pairing unavailable')
    }
    const second = new RemoteRuntimeSharedControlConnection(
      pairedRuntimeConnectionFromOffer(parsePairingCode(secondOffer.pairingUrl)!)
    )
    cleanups.push(() => second.close())
    const replies = await Promise.all(
      [remote, second].map((client) => client.request('status.get', { probe: true }, 5000))
    )
    expect(replies.map(({ ok }) => ok)).toEqual([true, true])
    await vi.waitFor(async () => {
      expect(await readFile(join(home, '.qwen', 'settings.json'), 'utf8')).toContain(
        'qwen-code-hook'
      )
    }, 10000)
    expect(store.getSettings().agentHookConsent?.codex).toBe('declined')
    if (dismissed) {
      expect(store.getSettings().agentHookConsent?.claude).toBeUndefined()
      expect(JSON.parse(await readFile(configFile, 'utf8'))).toEqual(userConfig)
      const hostConsent = createAgentHookConsentService(store, { shouldHydrateShellPath: false })
      const [installed] = await hostConsent.decide(['claude'], 'granted')
      expect(installed?.state).toBe('installed')
    } else {
      expect(store.getSettings().agentHookConsent?.claude).toBe('granted')
    }
    const config = await readFile(configFile, 'utf8')
    expect(JSON.parse(config)).toMatchObject(userConfig)
    expect(config).toContain('claude-hook')
  }
)
