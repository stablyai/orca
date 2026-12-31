// @orca-isolated-worker -- Committing uninstall permanently blocks provider startup in this worker.
import { existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runOrcaUninstallStep } from './orca-uninstall-cleanup'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createBackendCoreIpcHost } from '../backend/backend-core-ipc-host'
import { registerBackendUninstall } from '../backend/backend-uninstall-ipc-registration'
import type { Store } from '../persistence/loading-store/store'
import * as execution from './orca-uninstall-execution'
import type { OrcaUninstallPlan } from '../../shared/uninstall/orca-uninstall-types'
import { isDeferredAdmissionFenced } from '../daemon/providers/lifecycle/daemon-provider-lazy-fences'
import {
  isDeferredDaemonInitPending,
  registerDeferredDaemonProviderInitializer
} from '../daemon/providers/lifecycle/daemon-provider-lazy-init'
import { isHostUninstallFenced } from '../host/host-shutdown-state'
import {
  commitOrcaUninstall,
  prepareUninstallQuit,
  previewUninstall,
  runConfirmedTerminalStep,
  verifyUninstallDaemon,
  type UninstallHost
} from './orca-uninstall-execution'

const identity = {
  installKind: 'unknown',
  otherOrcaBuildName: null,
  appPath: null,
  removeAppCommand: null
} as const
const empty: OrcaUninstallPlan = {
  ...identity,
  agents: [],
  hosts: [],
  backgroundService: null,
  cliCommand: null,
  hookScripts: null,
  terminalDaemon: null
}

function daemonHost(): UninstallHost {
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected cleanup')
  }
  return {
    identity,
    platform: process.platform,
    homeDir: '/home',
    userDataPath: '/home/data',
    uid: 1000,
    disableAgentStatusHooks: unexpected,
    getCliStatus: unexpected,
    removeCli: unexpected,
    listHosts: unexpected,
    removeHostHooks: unexpected,
    listTerminalDaemonTargets: async () => [],
    isTerminalDaemonLive: async () => false,
    stopTerminalDaemon: unexpected
  }
}

it('removes a shared Pi extension when uninstall disables hooks', async () => {
  using home = mkdtempDisposableSync(join(tmpdir(), 'uninstall-pi-'))
  const host = daemonHost()
  host.homeDir = home.path
  const dir = join(host.homeDir, '.pi', 'agent')
  onTestFinished(() => void vi.unstubAllEnvs())
  vi.stubEnv('PI_CODING_AGENT_DIR', dir)
  vi.stubEnv('PI_CONFIG_DIR', '.omp')
  vi.stubEnv('PRIME_AGENT_CODING_AGENT_DIR', join(home.path, '.prime', 'agent'))
  vi.stubEnv('XDG_CONFIG_HOME', join(home.path, '.config'))
  mkdirSync(join(dir, 'extensions'), { recursive: true })
  const file = join(dir, 'extensions', 'orca-agent-status.ts')
  writeFileSync(file, '// @orca-managed-pi-extension\n')
  host.launchSettings = { agentDefaultEnv: { omp: { PI_CODING_AGENT_DIR: dir } } }
  host.disableAgentStatusHooks = async () => {}
  const plan: OrcaUninstallPlan = {
    ...empty,
    agents: [
      { agent: 'pi', paths: [{ path: file, orcaData: null }], state: 'present', detail: null }
    ]
  }
  const result = await runOrcaUninstallStep(plan, 'agent-hooks', host)
  expect(result.agents[0].state).toBe('removed')
  expect(existsSync(file)).toBe(false)
})

it('rejects a destructive confirmation after the core that previewed it exits', async () => {
  const preview = vi
    .spyOn(execution, 'previewUninstall')
    .mockResolvedValue({ plan: empty, targets: [] })
  const start = () => {
    const core = createBackendCoreIpcHost()
    registerBackendUninstall({
      registrar: core.registrar,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the empty preview reads only launch settings.
      store: { getSettings: () => ({}) } as Store,
      userDataPath: 'unused',
      callHost: async () => identity
    })
    return core
  }
  const first = start()
  const replacement = start()
  const signal = new AbortController().signal
  try {
    const plan = await first.invoke(
      { channel: 'orcaUninstall:getPlan', senderId: 1, args: [] },
      signal
    )
    if (!plan || typeof plan !== 'object' || !('planId' in plan) || !plan.planId) {
      throw new Error('Missing preview ID')
    }
    first.dispose()
    await expect(
      replacement.invoke(
        {
          channel: 'orcaUninstall:commitPlan',
          senderId: 1,
          args: [plan.planId]
        },
        signal
      )
    ).rejects.toThrow('Uninstall plan expired')
  } finally {
    preview.mockRestore()
    first.dispose()
    replacement.dispose()
  }
})

it('releases the fence for a new daemon and fences deferred startup before idle launchd cleanup', async () => {
  const host = daemonHost()
  host.platform = 'darwin'
  const idle = await previewUninstall(host, empty)
  registerDeferredDaemonProviderInitializer(async () => {})
  host.listTerminalDaemonTargets = async () => {
    expect(isHostUninstallFenced()).toBe(true)
    expect(isDeferredAdmissionFenced()).toBe(true)
    return ['first-launch']
  }
  const result = await commitOrcaUninstall(idle, host, () => {})
  expect(result.status).toBe('reconfirm')
  expect(result.preview.plan.terminalDaemon?.state).toBe('present')
  expect(result.preview.targets).toEqual(['first-launch'])
  expect(isHostUninstallFenced()).toBe(false)
  expect(isDeferredAdmissionFenced()).toBe(false)
  expect(isDeferredDaemonInitPending(false)).toBe(true)

  host.listTerminalDaemonTargets = async () => []
  let fencedAtCleanup = false
  host.stopTerminalDaemon = async () => {
    fencedAtCleanup = isHostUninstallFenced() && !isDeferredDaemonInitPending(false)
  }
  const confirmed = await commitOrcaUninstall(idle, host, () => {})
  expect(confirmed.status).toBe('committed')
  expect(confirmed.preview.plan.terminalDaemon).toBeNull()
  expect(fencedAtCleanup).toBe(true)
  expect(isHostUninstallFenced()).toBe(true)
  expect(isDeferredDaemonInitPending(false)).toBe(false)
})

it('preserves completed steps when an idle launchd job fails to boot out', async () => {
  const host = daemonHost()
  host.platform = 'darwin'
  host.removeHostHooks = async () => {}
  host.stopTerminalDaemon = async () => {
    throw new Error('Bootout failed')
  }
  const approved = await previewUninstall(host, {
    ...empty,
    planId: 'idle',
    hosts: [{ hostId: 'ssh', label: 'ssh', connected: true, state: 'present', detail: null }]
  })
  const failed = await commitOrcaUninstall(approved, host, () => {})
  expect(failed.status).toBe('committed')
  expect(failed.preview.plan).toMatchObject({
    planId: 'idle',
    hosts: [{ state: 'removed' }],
    terminalDaemon: { state: 'error', detail: 'Bootout failed' }
  })
  host.stopTerminalDaemon = async () => {}
  const retried = await runConfirmedTerminalStep(failed.preview, host)
  expect(retried.preview.plan.terminalDaemon?.state).toBe('removed')
})

it('blocks quit after daemon exit until the stopped launchd job is released', async () => {
  const host = daemonHost()
  host.platform = 'darwin'
  host.listTerminalDaemonTargets = async () => [JSON.stringify([false, 1, 42, 1, 'confirmed'])]
  host.stopTerminalDaemon = async () => {
    host.listTerminalDaemonTargets = async () => []
    throw new Error('Bootout failed')
  }
  const approved = await previewUninstall(host, empty)
  const failed = await commitOrcaUninstall(approved, host, () => {})
  const blocked = await prepareUninstallQuit(failed.preview, host)
  expect(blocked.preview.plan.terminalDaemon).toMatchObject({
    state: 'error',
    detail: 'Bootout failed'
  })
  host.stopTerminalDaemon = async () => {}
  expect((await prepareUninstallQuit(blocked.preview, host)).preview.plan.terminalDaemon).toBeNull()
})

it('keeps the confirmed daemon retryable until shutdown succeeds and it is no longer live', async () => {
  const host = daemonHost()
  let live = true
  host.isTerminalDaemonLive = async () => live
  const confirmed = JSON.stringify([false, 1, 42, 1, 'confirmed'])
  host.listTerminalDaemonTargets = async () => [confirmed]
  host.stopTerminalDaemon = async () => {
    throw new Error('Shutdown refused')
  }
  const approved = await previewUninstall(host, empty)
  host.listTerminalDaemonTargets = async () =>
    live ? [JSON.stringify([false, 1, 42, 1, 'confirmed', 'boot:1'])] : []
  const failed = await commitOrcaUninstall(approved, host, () => {})
  expect(failed.preview.plan.terminalDaemon).toMatchObject({
    state: 'error',
    detail: 'Shutdown refused'
  })

  host.stopTerminalDaemon = async () => {}
  const draining = await runConfirmedTerminalStep(failed.preview, host)
  expect(draining.preview.plan.terminalDaemon?.state).toBe('error')
  expect(draining.preview.targets).toEqual([confirmed])

  const inconclusive = await runConfirmedTerminalStep(draining.preview, {
    ...host,
    listTerminalDaemonTargets: async () => {
      throw new Error('Cannot verify the daemon')
    }
  })
  expect(inconclusive.status).toBe('committed')
  expect(inconclusive.preview.targets).toEqual([confirmed])
  expect(inconclusive.preview.plan.terminalDaemon?.state).toBe('needs-user')

  const other = JSON.stringify([false, 1, 42, 1, 'replacement'])
  const replacement = await runConfirmedTerminalStep(inconclusive.preview, {
    ...host,
    listTerminalDaemonTargets: async () => [other]
  })
  expect(replacement.status).toBe('reconfirm')
  expect(replacement.preview.targets).toEqual([other])

  host.stopTerminalDaemon = async () => {
    live = false
  }
  const stopped = await runConfirmedTerminalStep(draining.preview, host)
  expect(stopped.preview.plan.terminalDaemon).toMatchObject({ state: 'removed', detail: null })
})

it('keeps completed cleanup during repeated unverified probes until a new target needs approval', async () => {
  const host = daemonHost()
  const completed: OrcaUninstallPlan = {
    ...empty,
    planId: 'done',
    hookScripts: { location: '~/hooks', state: 'removed', detail: null }
  }
  host.listTerminalDaemonTargets = async () => {
    throw new Error('Cannot verify the daemon')
  }
  const finish = await verifyUninstallDaemon({ plan: completed, targets: [] }, host)
  const retry = await runConfirmedTerminalStep(finish.preview, host)
  for (const result of [finish, retry]) {
    expect(result.status).toBe('committed')
    expect(result.preview.plan).toMatchObject({
      planId: 'done',
      hookScripts: { state: 'removed' },
      terminalDaemon: { state: 'needs-user' }
    })
  }

  host.listTerminalDaemonTargets = async () => []
  const clear = await runConfirmedTerminalStep(retry.preview, host)
  expect(clear).toEqual({ status: 'committed', preview: { plan: completed, targets: [] } })

  host.listTerminalDaemonTargets = async () => [JSON.stringify([false, 68, 123, 456, 'new'])]
  const changed = await verifyUninstallDaemon(retry.preview, host)
  expect(changed.status).toBe('reconfirm')
  expect(changed.preview.plan.terminalDaemon?.state).toBe('present')
})
