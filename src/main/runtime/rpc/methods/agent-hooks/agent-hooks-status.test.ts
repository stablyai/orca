import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  clearManagedAgentHookOutcomes,
  mergeManagedAgentHookReport,
  recordManagedAgentHookOutcomes
} from '../../../../agent-hooks/installation/managed-agent-hook-status-report'
import { registerManagedHostAgentHookStatusReader } from '../../../hosts/management/managed-host-agent-hook-status-registry'
import { readManagedHostAgentHookStatuses } from '../../../../ipc/runtime-environments/managed-orcad/managed-host-agent-hook-status'
import { AGENT_HOOK_METHODS } from './agent-hooks'
import { STATUS_METHODS } from '../host-management/status'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrcaRuntimeRpcServer } from '../../server/runtime-rpc'
import { addEnvironmentFromPairingCode } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { writeRuntimeEnvironmentSidecarEntry } from '../../../../../shared/remote-runtime/host-store/runtime-environment-sidecar'
import { parsePairingCode } from '../../../../../shared/remote-runtime/pairing/pairing'
import { RuntimeClient } from '../../../../../cli/runtime/client'
import { AGENT_HOOK_HANDLERS } from '../../../../../cli/agents/agent-hooks'
import { RuntimeClientError } from '../../../../../cli/runtime/connection/types'
import { ignoresRemoteSelection } from '../../../../../cli/dispatch/remote-selection-scope'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  registerManagedHostAgentHookStatusReader(null)
  clearManagedAgentHookOutcomes()
  for (const fn of cleanups.splice(0).toReversed()) {
    await fn()
  }
})

type TestRuntimeStore = NonNullable<ConstructorParameters<typeof OrcaRuntimeService>[0]>

function stubSettingsStore(settings: Partial<GlobalSettings>): TestRuntimeStore {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal settings store to OrcaRuntimeService.
  const fullSettings = settings as GlobalSettings
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes minimal settings store to OrcaRuntimeService.
  return {
    getSettings: () => fullSettings,
    getWorkspaceSession: () => undefined,
    getWorkspaceSessions: () => ({}),
    getRepos: () => [],
    getAllWorktreeMeta: () => ({})
  } as unknown as TestRuntimeStore
}

describe('agentHooks.status across managed SSH hosts (#27399)', () => {
  it('merges startup skip outcomes without overriding live disk hook state', () => {
    recordManagedAgentHookOutcomes([
      {
        agent: 'codex',
        state: 'skipped',
        configPath: '',
        managedHooksPresent: false,
        detail: 'CLI not found; managed hook install skipped.',
        skipReason: 'cli_not_found'
      },
      {
        agent: 'claude',
        state: 'skipped',
        configPath: '',
        managedHooksPresent: false,
        detail: 'CLI not found',
        skipReason: 'cli_not_found'
      }
    ])
    const merged = mergeManagedAgentHookReport(
      [
        {
          agent: 'codex',
          state: 'not_installed',
          configPath: '/tmp/codex',
          managedHooksPresent: false,
          detail: null
        },
        {
          agent: 'claude',
          state: 'installed',
          configPath: '/tmp/claude',
          managedHooksPresent: true,
          detail: null
        },
        {
          agent: 'gemini',
          state: 'not_installed',
          configPath: '/tmp/gemini',
          managedHooksPresent: false,
          detail: null
        }
      ],
      { agentStatusHooksEnabled: true, disabledTuiAgents: ['gemini'] }
    )
    expect(merged.find((s) => s.agent === 'codex')).toMatchObject({
      state: 'skipped',
      skipReason: 'cli_not_found'
    })
    expect(merged.find((s) => s.agent === 'claude')).toMatchObject({
      state: 'installed'
    })
    expect(merged.find((s) => s.agent === 'gemini')).toMatchObject({
      state: 'skipped',
      skipReason: 'agent_disabled'
    })
  })

  it('reports live, unsupported, and unavailable SSH-managed hosts over real E2EE RPC and supports remote CLI status', async () => {
    expect(ignoresRemoteSelection(['agent', 'hooks', 'status'])).toBe(true)
    expect(
      ignoresRemoteSelection(['agent', 'hooks', 'status'], new Map([['environment', 'ssh-1']]))
    ).toBe(false)
    expect(
      ignoresRemoteSelection(['agent', 'hooks', 'status'], new Map([['pairing-code', 'code-1']]))
    ).toBe(false)
    expect(
      ignoresRemoteSelection(['agent', 'hooks', 'on'], new Map([['environment', 'ssh-1']]))
    ).toBe(true)
    expect(
      ignoresRemoteSelection(['agent', 'hooks', 'off'], new Map([['environment', 'ssh-1']]))
    ).toBe(true)

    const root = mkdtempSync(join(tmpdir(), 'agent-hooks-status-27399-'))
    const liveUserData = join(root, 'live-ud')
    const oldUserData = join(root, 'old-ud')
    const downUserData = join(root, 'down-ud')
    const clientUserData = join(root, 'client-ud')
    mkdirSync(liveUserData, { recursive: true, mode: 0o700 })
    mkdirSync(oldUserData, { recursive: true, mode: 0o700 })
    mkdirSync(downUserData, { recursive: true, mode: 0o700 })
    mkdirSync(clientUserData, { recursive: true, mode: 0o700 })
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))

    const liveRuntime = new OrcaRuntimeService(
      stubSettingsStore({ agentStatusHooksEnabled: true, disabledTuiAgents: ['gemini'] })
    )
    const oldRuntime = new OrcaRuntimeService(stubSettingsStore({ agentStatusHooksEnabled: true }))
    const downRuntime = new OrcaRuntimeService(stubSettingsStore({ agentStatusHooksEnabled: true }))

    const liveServer = new OrcaRuntimeRpcServer({
      runtime: liveRuntime,
      methods: [...STATUS_METHODS, ...AGENT_HOOK_METHODS],
      userDataPath: liveUserData,
      enableWebSocket: true,
      wsPort: 0
    })
    const oldServer = new OrcaRuntimeRpcServer({
      runtime: oldRuntime,
      methods: [...STATUS_METHODS],
      userDataPath: oldUserData,
      enableWebSocket: true,
      wsPort: 0
    })
    const downServer = new OrcaRuntimeRpcServer({
      runtime: downRuntime,
      methods: [...STATUS_METHODS, ...AGENT_HOOK_METHODS],
      userDataPath: downUserData,
      enableWebSocket: true,
      wsPort: 0
    })
    await liveServer.start()
    await oldServer.start()
    await downServer.start()
    cleanups.push(
      () => liveServer.stop(),
      () => oldServer.stop()
    )

    const liveCreated = liveServer.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'live-ssh-box'
    })
    const oldCreated = oldServer.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'old-ssh-box'
    })
    const downCreated = downServer.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'down-ssh-box'
    })
    await downServer.stop()
    if (!liveCreated.available || !oldCreated.available || !downCreated.available) {
      throw new Error('Failed to create pairing offers')
    }
    const livePairing = liveCreated.pairingUrl
    const oldPairing = oldCreated.pairingUrl
    const downPairing = downCreated.pairingUrl
    const livePort = Number(new URL(parsePairingCode(livePairing)!.endpoint).port)
    const oldPort = Number(new URL(parsePairingCode(oldPairing)!.endpoint).port)
    const downPort = Number(new URL(parsePairingCode(downPairing)!.endpoint).port)

    const liveEnv = await addEnvironmentFromPairingCode(clientUserData, {
      name: 'live-ssh-box',
      pairingCode: livePairing,
      connectionDependency: 'ssh-tunnel'
    })
    const oldEnv = await addEnvironmentFromPairingCode(clientUserData, {
      name: 'old-ssh-box',
      pairingCode: oldPairing,
      connectionDependency: 'ssh-tunnel'
    })
    const downEnv = await addEnvironmentFromPairingCode(clientUserData, {
      name: 'down-ssh-box',
      pairingCode: downPairing,
      connectionDependency: 'ssh-tunnel'
    })
    const allEnvs = [liveEnv, oldEnv, downEnv]
    writeRuntimeEnvironmentSidecarEntry(clientUserData, allEnvs, liveEnv, {
      orcadDeployment: {
        sshTargetId: 'ssh-live',
        sshTargetGeneration: 1,
        localPort: livePort,
        remotePort: livePort
      }
    })
    writeRuntimeEnvironmentSidecarEntry(clientUserData, allEnvs, oldEnv, {
      orcadDeployment: {
        sshTargetId: 'ssh-old',
        sshTargetGeneration: 1,
        localPort: oldPort,
        remotePort: oldPort
      }
    })
    writeRuntimeEnvironmentSidecarEntry(clientUserData, allEnvs, downEnv, {
      orcadDeployment: {
        sshTargetId: 'ssh-down',
        sshTargetGeneration: 1,
        localPort: downPort,
        remotePort: downPort
      }
    })

    // 1. Direct remote CLI `--environment live-ssh-box` over real E2EE WebSocket.
    const remoteClient = new RuntimeClient(clientUserData, undefined, null, liveEnv.name)
    const logged: string[] = []
    const origLog = console.log
    console.log = (msg?: unknown) => logged.push(String(msg ?? ''))
    try {
      await AGENT_HOOK_HANDLERS['agent hooks status']!({
        client: remoteClient,
        cwd: root,
        json: true,
        flags: new Map([['environment', liveEnv.name]])
      })
    } finally {
      console.log = origLog
    }
    const remoteParsed = JSON.parse(logged.join('\n'))
    expect(remoteParsed.ok).toBe(true)
    expect(remoteParsed.result.target).toBe('live-ssh-box')
    expect(remoteParsed.result.enabled).toBe(true)
    expect(remoteParsed.result.statuses.length).toBeGreaterThan(0)
    expect(
      remoteParsed.result.statuses.find((s: { agent: string }) => s.agent === 'gemini')
    ).toMatchObject({ state: 'skipped', skipReason: 'agent_disabled' })

    // 2. Direct remote CLI against older server returns incompatible_runtime.
    const oldClient = new RuntimeClient(clientUserData, undefined, null, oldEnv.name)
    await expect(
      AGENT_HOOK_HANDLERS['agent hooks status']!({
        client: oldClient,
        cwd: root,
        json: true,
        flags: new Map([['environment', oldEnv.name]])
      })
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof RuntimeClientError && err.code === 'incompatible_runtime'
    )

    // 3. Desktop managed-host aggregator classifies live / unsupported / unavailable cleanly.
    const managedHosts = await readManagedHostAgentHookStatuses(() => clientUserData)
    expect(managedHosts.find((h) => h.environmentId === liveEnv.id)).toMatchObject({
      environmentName: 'live-ssh-box',
      sshTargetId: 'ssh-live',
      state: 'available',
      enabled: true
    })
    expect(managedHosts.find((h) => h.environmentId === oldEnv.id)).toMatchObject({
      environmentName: 'old-ssh-box',
      sshTargetId: 'ssh-old',
      state: 'unsupported'
    })
    expect(managedHosts.find((h) => h.environmentId === downEnv.id)).toMatchObject({
      environmentName: 'down-ssh-box',
      sshTargetId: 'ssh-down',
      state: 'unavailable'
    })

    // 4. Local CLI agentHooks.status aggregates managedHosts without recursing on remote callers.
    registerManagedHostAgentHookStatusReader(() =>
      readManagedHostAgentHookStatuses(() => clientUserData)
    )
    const localClient = new RuntimeClient(liveUserData, undefined, null, null)
    const desktopStatus = await localClient.call<{
      enabled: boolean
      statuses: unknown[]
      managedHosts?: { environmentId: string; state: string }[]
    }>('agentHooks.status')
    expect(desktopStatus.result.managedHosts).toHaveLength(3)

    const remoteStatus = await remoteClient.call<{
      enabled: boolean
      statuses: unknown[]
      managedHosts?: { environmentId: string; state: string }[]
    }>('agentHooks.status')
    expect(remoteStatus.result.managedHosts).toBeUndefined()
  })
})
