import { AsyncLocalStorage } from 'node:async_hooks'
import { tmpdir } from 'node:os'
import { resolveWindowsPathExecutableIfPresent } from '@orca/process-host/windows-path-executable'
import { parseRoutableExecutionHostId } from '../../../shared/execution-host/execution-host'
import { CATALOG_WINDOWS_GIT_MISSING } from '../../../shared/plugins/catalog/plugin-catalog-git-error'
import { readWslHostDeployments } from '../../../shared/remote-runtime/host-store/runtime-environment-registry'
import { awaitWindowsHostGitEnvironmentReady } from '../../git/command-runner/host-routing/windows-host-git-environment'
import { defaultWslCliDistroAsync } from '../../git/command-runner/host-routing/wsl-command-resolution'
import { listConfirmedRunningWslDistros } from '../../wsl/discovery/wsl-background-distro-gate'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'
import { resolveWslDistroName } from '../../wsl/discovery/wsl-distro-registry-id'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import {
  runAsWslUserAct,
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { isWslOrcadEnvironmentId } from '../../wsl/orcad/wsl-orcad-environment-id'

type PluginGitRuntime = { wslDistro?: string; guestRepository?: string }
const runtime = new AsyncLocalStorage<PluginGitRuntime>()
const userAct = new AsyncLocalStorage<{ active: boolean; distro?: string }>()
const gitAvailable = new Map<string, Promise<void>>()
let profile: { userDataPath: string; defaultHost: () => string | null | undefined } | undefined

export function configurePluginGitProfile(value: typeof profile): void {
  profile = value
}

export async function runWithPluginGitUserAct<T>(fn: () => Promise<T>): Promise<T> {
  const scope = { active: true }
  try {
    return await userAct.run(scope, fn)
  } finally {
    scope.active = false
  }
}

export function isPluginGitUserAct(): boolean {
  return userAct.getStore()?.active === true
}

export function pluginGitExecutionHost(host: string): string {
  const distro = userAct.getStore()?.distro
  return distro ? `WSL ${distro} on ${host}` : host
}

async function selectDistro(): Promise<string | null> {
  const parsed = parseRoutableExecutionHostId(profile?.defaultHost())
  const records = profile ? (await readWslHostDeployments(profile.userDataPath)).deployments : []
  if (parsed?.kind === 'runtime' && isWslOrcadEnvironmentId(parsed.environmentId)) {
    const record = records.find((r) => r.environmentId === parsed.environmentId)
    const name = record?.distro ?? parsed.environmentId.slice(4)
    const actual = await resolveWslDistroName(name, record?.distroId)
    if (actual || (actual === null && record)) {
      return actual || name
    }
  }
  if (records.length) {
    const running = await listConfirmedRunningWslDistros()
    const active = running.find((name) =>
      records.some((r) => r.distro.toLowerCase() === name.toLowerCase())
    )
    if (active) {
      return active
    }
    for (const record of records) {
      const actual = await resolveWslDistroName(record.distro, record.distroId)
      if (actual !== false) {
        return actual ?? record.distro
      }
    }
  }
  return defaultWslCliDistroAsync()
}

function missingGit(): Error {
  return Object.assign(
    new Error(`Install Git for Windows or Git in WSL: ${CATALOG_WINDOWS_GIT_MISSING}`),
    { code: CATALOG_WINDOWS_GIT_MISSING }
  )
}

export async function assertPluginGitDistro(distro: string): Promise<void> {
  const blocked = await blockedWslDistroForExec(distro)
  if (blocked?.state === 'stopped') {
    throw new WslDistroStoppedError(distro)
  }
  if (blocked) {
    throw new WslDistroUnverifiableError(distro)
  }
}

async function probeGit(distro: string): Promise<void> {
  const result = await runWslProcess({
    distro,
    loginPath: 'preferred',
    script: 'LC_ALL=C command -v git >/dev/null || exit 42',
    timeoutMs: 15000,
    maxOutputBytes: 4096
  })
  if (!result.timedOut && result.code === 0) {
    return
  }
  if (result.code === 42 && result.environmentResolved) {
    throw missingGit()
  }
  throw new WslDistroUnverifiableError(distro)
}

export async function withPluginGitRuntime<T>(fn: () => Promise<T>): Promise<T> {
  const current = runtime.getStore()
  if (current) {
    if (current.wslDistro) {
      await assertPluginGitDistro(current.wslDistro)
    }
    return fn()
  }
  if (process.platform !== 'win32') {
    return runtime.run({}, fn)
  }
  await awaitWindowsHostGitEnvironmentReady({ cwd: tmpdir() })
  const act = userAct.getStore()
  if (act) {
    delete act.distro
  }
  if (resolveWindowsPathExecutableIfPresent('git')) {
    return runtime.run({}, fn)
  }
  const distro = await selectDistro()
  if (!distro) {
    throw missingGit()
  }
  const run = async (): Promise<T> => {
    await assertPluginGitDistro(distro)
    const key = distro.toLowerCase()
    let probe = gitAvailable.get(key)
    if (!probe) {
      probe = probeGit(distro).catch((error: unknown) => {
        gitAvailable.delete(key)
        throw error
      })
      gitAvailable.set(key, probe)
    }
    await probe
    return runtime.run({ wslDistro: distro }, fn)
  }
  if (!act?.active) {
    return run()
  }
  act.distro = distro
  return runAsWslUserAct(distro, run)
}

export function pluginGitRuntime(): PluginGitRuntime {
  return runtime.getStore() ?? {}
}

export function withPluginGitRepository<T>(
  guestRepository: string,
  fn: () => Promise<T>
): Promise<T> {
  return runtime.run({ ...pluginGitRuntime(), guestRepository }, fn)
}
