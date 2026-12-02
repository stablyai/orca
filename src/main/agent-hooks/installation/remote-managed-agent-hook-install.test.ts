import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { orcadServeProcessSpec } from '../../../cli/runtime/serve/startup/serve-orcad-launch'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import { startOrcadManagedAgentHooks } from '../../orcad/host-runtime/orcad-managed-agent-hooks'
import { createOrcadRuntimeRpcServer } from '../../orcad/host-runtime/orcad-runtime-rpc'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { WebSocketTransport } from '../../runtime/rpc/transports/websocket/ws-transport'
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
    const runtime = new OrcaRuntimeService()
    let server: OrcaRuntimeRpcServer
    if (mode === 'orcad serve') {
      const spec = orcadServeProcessSpec(
        { kind: 'orcad', runtime: process.execPath, entry: '', version: '1.4.288' },
        {},
        profile,
        {}
      )
      vi.stubEnv('ORCA_SERVE_DESKTOP_PROFILE', spec.env?.ORCA_SERVE_DESKTOP_PROFILE)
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
    await vi.waitFor(async () => {
      const config = await readFile(configFile, 'utf8')
      expect(JSON.parse(config)).toMatchObject(userConfig)
      expect(config).toContain('claude-hook')
    }, 10000)
    expect(settings.agentHookConsent).toMatchObject({ claude: 'granted', codex: 'declined' })
  }
)
