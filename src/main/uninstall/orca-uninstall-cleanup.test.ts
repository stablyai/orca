// @orca-isolated-worker -- Committing uninstall permanently blocks provider startup in this worker.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import type { OrcaUninstallPlan } from '../../shared/uninstall/orca-uninstall-types'
import { isDeferredAdmissionFenced } from '../daemon/providers/lifecycle/daemon-provider-lazy-fences'
import {
  isDeferredDaemonInitPending,
  registerDeferredDaemonProviderInitializer
} from '../daemon/providers/lifecycle/daemon-provider-lazy-init'
import { isHostUninstallFenced } from '../startup/quit/host-shutdown-state'
import { buildOrcaUninstallPlan, runOrcaUninstallStep } from './orca-uninstall-cleanup'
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

it('plans and removes userData agent-hooks when the home script dir is absent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-uninstall-hook-scripts-'))
  try {
    const homeDir = join(root, 'home')
    const userDataPath = join(root, 'userData')
    const runtimeDir = join(userDataPath, 'agent-hooks')
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(join(runtimeDir, 'endpoint.cmd'), 'endpoint')

    const host = daemonHost()
    host.platform = 'win32'
    host.homeDir = homeDir
    host.userDataPath = userDataPath
    host.getCliStatus = async () => null
    host.listHosts = async () => []
    host.runServiceManager = async () => ({ code: 0, out: '' })

    const plan = await buildOrcaUninstallPlan(host)
    expect(plan.hookScripts).toMatchObject({ state: 'present' })
    expect(plan.hookScripts?.location).toContain(runtimeDir)

    // The agent-hooks step runs first and clears the entries that would keep the scripts.
    const result = await runOrcaUninstallStep({ ...plan, agents: [] }, 'hook-scripts', host)
    expect(result.hookScripts).toMatchObject({ state: 'removed', detail: null })
    expect(existsSync(runtimeDir)).toBe(false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'plans the hook-scripts step when the runtime dir exists but cannot be accessed',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-uninstall-hook-scripts-'))
    const runtimeDir = join(root, 'userData', 'agent-hooks')
    try {
      mkdirSync(runtimeDir, { recursive: true })
      writeFileSync(join(runtimeDir, 'endpoint.cmd'), 'endpoint')
      // EACCES is not absence: only ENOENT/ENOTDIR may skip the step, otherwise the
      // removal helper must get its chance to report the access failure.
      chmodSync(runtimeDir, 0o000)

      const host = daemonHost()
      host.platform = 'win32'
      host.homeDir = join(root, 'home')
      host.userDataPath = join(root, 'userData')
      host.getCliStatus = async () => null
      host.listHosts = async () => []
      host.runServiceManager = async () => ({ code: 0, out: '' })

      const plan = await buildOrcaUninstallPlan(host)
      expect(plan.hookScripts).toMatchObject({ state: 'present' })
      expect(plan.hookScripts?.location).toContain(runtimeDir)

      const result = await runOrcaUninstallStep({ ...plan, agents: [] }, 'hook-scripts', host)
      expect(result.hookScripts?.state).toBe('error')
    } finally {
      chmodSync(runtimeDir, 0o755)
      rmSync(root, { recursive: true, force: true })
    }
  }
)

it('reconfirms instead of deleting hook dirs when a second install appears after preview', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-uninstall-hook-scripts-'))
  try {
    const homeDir = join(root, 'home')
    const userDataPath = join(root, 'userData')
    const runtimeDir = join(userDataPath, 'agent-hooks')
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(join(runtimeDir, 'endpoint.cmd'), 'endpoint')

    const host = daemonHost()
    host.platform = 'win32'
    host.homeDir = homeDir
    host.userDataPath = userDataPath
    host.getCliStatus = async () => null
    host.listHosts = async () => []
    host.runServiceManager = async () => ({ code: 0, out: '' })

    // Preview snapshot says no other build; a second one appears before commit.
    const plan = await buildOrcaUninstallPlan(host)
    expect(plan.otherOrcaBuildName).toBeNull()
    const approved = await previewUninstall(host, { ...plan, agents: [] })

    host.findOtherOrcaBuild = async () => 'Orca RC'
    const result = await commitOrcaUninstall(approved, host, () => {})
    expect(result.status).toBe('reconfirm')
    expect(result.preview.plan.otherOrcaBuildName).toBe('Orca RC')
    expect(existsSync(runtimeDir)).toBe(true)

    // The reconfirmed plan now names the other build, so its commit keeps the dirs.
    host.findOtherOrcaBuild = async () => null
    const kept = await commitOrcaUninstall(result.preview, host, () => {})
    expect(kept.status).toBe('committed')
    expect(kept.preview.plan.hookScripts).toMatchObject({ state: 'kept-shared' })
    expect(existsSync(runtimeDir)).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('fails commit closed when the fresh other-install probe throws', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-uninstall-hook-scripts-'))
  try {
    const homeDir = join(root, 'home')
    const userDataPath = join(root, 'userData')
    const runtimeDir = join(userDataPath, 'agent-hooks')
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(join(runtimeDir, 'endpoint.cmd'), 'endpoint')

    const host = daemonHost()
    host.platform = 'win32'
    host.homeDir = homeDir
    host.userDataPath = userDataPath
    host.getCliStatus = async () => null
    host.listHosts = async () => []
    host.runServiceManager = async () => ({ code: 0, out: '' })

    const plan = await buildOrcaUninstallPlan(host)
    const approved = await previewUninstall(host, { ...plan, agents: [] })
    host.findOtherOrcaBuild = async () => {
      throw new Error('probe failed')
    }

    await expect(commitOrcaUninstall(approved, host, () => {})).rejects.toThrow('probe failed')
    expect(existsSync(runtimeDir)).toBe(true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
