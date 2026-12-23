import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { RpcContext } from '../../core'

// Hook status reads the agent configs in the host home, independently of Orca's user data.
const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => home.dir
}))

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

  it('reports live, unsupported, and unavailable SSH-managed hosts over real E2EE RPC without remote recursion', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agent-hooks-status-27399-'))
    home.dir = root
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
    const livePort = Number(new URL(parsePairingCode(liveCreated.pairingUrl)!.endpoint).port)
    const oldPort = Number(new URL(parsePairingCode(oldCreated.pairingUrl)!.endpoint).port)
    const downPort = Number(new URL(parsePairingCode(downCreated.pairingUrl)!.endpoint).port)

    const liveEnv = await addEnvironmentFromPairingCode(clientUserData, {
      name: 'live-ssh-box',
      pairingCode: liveCreated.pairingUrl,
      connectionDependency: 'ssh-tunnel'
    })
    const oldEnv = await addEnvironmentFromPairingCode(clientUserData, {
      name: 'old-ssh-box',
      pairingCode: oldCreated.pairingUrl,
      connectionDependency: 'ssh-tunnel'
    })
    const downEnv = await addEnvironmentFromPairingCode(clientUserData, {
      name: 'down-ssh-box',
      pairingCode: downCreated.pairingUrl,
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

    const managedHosts = await readManagedHostAgentHookStatuses(() => clientUserData)
    expect(managedHosts.find((h) => h.environmentId === liveEnv.id)).toMatchObject({
      environmentName: 'live-ssh-box',
      sshTargetId: 'ssh-live',
      state: 'available',
      enabled: true
    })
    expect(
      managedHosts
        .find((h) => h.environmentId === liveEnv.id)
        ?.statuses?.find((s) => s.agent === 'gemini')
    ).toMatchObject({ state: 'skipped', skipReason: 'agent_disabled' })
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

    // Local callers aggregate managedHosts; remote callers inspect this host alone.
    registerManagedHostAgentHookStatusReader(() =>
      readManagedHostAgentHookStatuses(() => clientUserData)
    )
    const statusMethod = AGENT_HOOK_METHODS.find((m) => m.name === 'agentHooks.status')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agentHooks.status takes null params.
    const nullParams = null as never
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agentHooks.status only reads runtime and clientKind.
    const localCtx = { runtime: liveRuntime, clientKind: undefined } as unknown as RpcContext
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agentHooks.status only reads runtime and clientKind.
    const remoteCtx = { runtime: liveRuntime, clientKind: 'runtime' } as unknown as RpcContext

    const localResult = await statusMethod.handler(nullParams, localCtx)
    expect(localResult).toMatchObject({ enabled: true })
    expect('managedHosts' in localResult && localResult.managedHosts).toHaveLength(3)

    const remoteResult = await statusMethod.handler(nullParams, remoteCtx)
    expect('managedHosts' in remoteResult).toBe(false)
  })
})
