import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { RemoteRuntimeSharedControlConnection } from '../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import { ORCA_SERVE_DESKTOP_PROFILE_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import { startOrcadManagedAgentHooks } from '../../orcad/host-runtime/orcad-managed-agent-hooks'
import { createOrcadRuntimeRpcServer } from '../../orcad/host-runtime/orcad-runtime-rpc'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrcaRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { WebSocketTransport } from '../../runtime/rpc/transports/websocket/ws-transport'
import { reconcileStartupManagedAgentHooks } from './managed-agent-hook-startup'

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
  { mode: 'orcad serve', forwarded: true }
] as const)(
  'startup repairs hooks on $mode and pairing records no consent',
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
    vi.stubEnv('ORCA_USER_DATA_PATH', profile)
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
      profileBornThisLoad: false,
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
      vi.stubEnv(ORCA_SERVE_DESKTOP_PROFILE_ENV, '1')
      startOrcadManagedAgentHooks(
        store,
        () => {},
        (cleanup: BackendServiceCleanup) => cleanups.push(() => cleanup({ failed: false }))
      )
      server = createOrcadRuntimeRpcServer(
        runtime,
        profile,
        { port: 0, pairingAddress: forwarded ? '127.0.0.1' : undefined },
        '127.0.0.1'
      )
    } else {
      await reconcileStartupManagedAgentHooks({
        getSettings: store.getSettings,
        isQuitting: () => stopping,
        shouldHydrateShellPath: false
      })
      server = new OrcaRuntimeRpcServer({
        runtime,
        userDataPath: profile,
        enableWebSocket: true,
        wsPort: 0
      })
    }
    cleanups.push(() => {
      stopping = true
      return server.stop()
    })
    await server.start()
    let repairedConfig = ''
    await vi.waitFor(async () => {
      repairedConfig = await readFile(configFile, 'utf8')
      expect(JSON.parse(repairedConfig)).toMatchObject(userConfig)
      expect(repairedConfig).toContain('claude-hook')
    }, 10000)
    expect(settings.agentHookConsent).toEqual({ codex: 'declined' })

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
    const status = await remote.request('status.get', { probe: true }, 5000)
    expect(status.ok).toBe(true)
    // A host that already used Orca holds no question, says so to no one, and takes no answer.
    expect(JSON.stringify(status)).not.toContain('agent-hooks.question')
    expect(await remote.request('agentHooks.openQuestion', undefined, 5000)).toMatchObject({
      ok: true,
      result: { open: false }
    })
    expect(
      await remote.request('agentHooks.answer', { choice: 'dont-ask-again' }, 5000)
    ).toMatchObject({ ok: false })
    expect(await readFile(configFile, 'utf8')).toBe(repairedConfig)
    expect(settings.agentHookConsent).toEqual({ codex: 'declined' })
  }
)
