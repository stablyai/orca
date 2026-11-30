import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  ORCAD_TARBALL_LAUNCHER_REL,
  detectOrcadTarballInstall,
  resolveOrcadCurrentReleasePath,
  type OrcadTarballInstall
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import {
  readOrcadUpdateStateSync,
  rollbackOrcadPendingUpdate,
  writeOrcadUpdateState,
  type OrcadPendingHealthUpdateState
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-update-state'
import {
  SERVE_SUPERVISOR_APP_ROOT_ENV,
  execveThisProcess
} from '../supervision/serve-supervisor-relocation'

const TARGET_PROBE_TIMEOUT_MS = 15_000
export const DEFAULT_ORCAD_UPDATE_HEALTH_TIMEOUT_MS = 60_000
export const ORCAD_TEST_UPDATE_HEALTH_TIMEOUT_ENV = 'ORCA_TEST_ORCAD_UPDATE_HEALTH_TIMEOUT_MS'

export type SupervisedOrcadTarballUpdate = {
  isCurrentSuperseded: () => boolean
  reexecIfSuperseded: (isStopped: () => boolean) => Promise<string | null>
  preparePendingHealthAttempt: (
    isStopped: () => boolean
  ) => Promise<OrcadPendingHealthUpdateState | null>
  rollbackAfterHealthFailure: (
    state: OrcadPendingHealthUpdateState,
    reason: string
  ) => Promise<void>
}

export type SupervisedOrcadTarballUpdateDeps = {
  install: OrcadTarballInstall
  argv: readonly string[]
  env: NodeJS.ProcessEnv
  execve: (file: string, args: string[], env: NodeJS.ProcessEnv) => void
  log: (line: string) => void
  probe?: (launcherPath: string, env: NodeJS.ProcessEnv) => Promise<string | null>
}

function safeRealpath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function tarballReexecEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env }
  for (const name of [
    'ELECTRON_RUN_AS_NODE',
    SERVE_SUPERVISOR_APP_ROOT_ENV,
    'ORCA_APP_EXECUTABLE',
    'ORCA_SERVE_RUNTIME'
  ]) {
    delete next[name]
  }
  return next
}

async function defaultProbeTarget(
  launcherPath: string,
  env: NodeJS.ProcessEnv
): Promise<string | null> {
  try {
    const result = await runProcess({
      program: launcherPath,
      args: ['--version'],
      env,
      timeoutMs: TARGET_PROBE_TIMEOUT_MS,
      maxOutputBytes: 64 * 1024
    })
    if (result.code === 0 && !result.timedOut) {
      return null
    }
    const detail = result.timedOut ? 'timed out' : result.stderr.trim().split('\n')[0]
    return detail || `exit ${String(result.code)}`
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

export function resolveOrcadUpdateHealthTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[ORCAD_TEST_UPDATE_HEALTH_TIMEOUT_ENV]?.trim()
  if (raw) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= 100 && parsed <= 300_000) {
      return Math.trunc(parsed)
    }
  }
  return DEFAULT_ORCAD_UPDATE_HEALTH_TIMEOUT_MS
}

export function createSupervisedOrcadTarballUpdate(
  deps: SupervisedOrcadTarballUpdateDeps
): SupervisedOrcadTarballUpdate {
  const { install } = deps
  const runningRelease = safeRealpath(install.releaseRoot)
  const stableLauncher = join(install.installRoot, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
  const probe = deps.probe ?? defaultProbeTarget

  const isCurrentSuperseded = (): boolean => {
    const current = resolveOrcadCurrentReleasePath(install.installRoot)
    return current !== null && current !== runningRelease
  }

  const reexecIfSuperseded = async (isStopped: () => boolean): Promise<string | null> => {
    const current = resolveOrcadCurrentReleasePath(install.installRoot)
    if (!current || current === runningRelease) {
      return null
    }
    const env = tarballReexecEnv(deps.env)
    const targetLauncher = join(current, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
    const probeError = await probe(targetLauncher, env)
    if (probeError) {
      const state = readOrcadUpdateStateSync(install.installRoot)
      const stateTargetsCurrent =
        state?.phase === 'pending-health' &&
        safeRealpath(join(install.installRoot, ...state.targetRelease.split('/'))) === current
      if (stateTargetsCurrent) {
        const reason = `New release failed pre-start version check: ${probeError}`
        deps.log(`[serve] ${reason}; rolling back to ${state.fromVersion}.`)
        await rollbackOrcadPendingUpdate(install.installRoot, state, reason)
        if (!isCurrentSuperseded()) {
          return reason
        }
        // Flat installs rolled back into releases/<fromVersion>: re-exec into the versioned layout.
        if (isStopped()) {
          return 'the service is stopping'
        }
        try {
          deps.execve(stableLauncher, [stableLauncher, ...deps.argv.slice(2)], env)
        } catch (error) {
          return error instanceof Error ? error.message : String(error)
        }
      }
      return `new release launcher failed (${probeError})`
    }
    if (isStopped()) {
      return 'the service is stopping'
    }
    deps.log(`[serve] Switching supervised Orca server to ${current}.`)
    try {
      deps.execve(stableLauncher, [stableLauncher, ...deps.argv.slice(2)], env)
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
    return 'could not re-exec into the updated Orca release'
  }

  const rollbackAfterHealthFailure = async (
    state: OrcadPendingHealthUpdateState,
    reason: string
  ): Promise<void> => {
    const latest = readOrcadUpdateStateSync(install.installRoot)
    if (latest?.phase !== 'pending-health' || latest.targetVersion !== state.targetVersion) {
      return
    }
    deps.log(
      `[serve] Orca ${state.targetVersion} failed post-update health check (${reason}); rolling back to ${state.fromVersion}.`
    )
    await rollbackOrcadPendingUpdate(install.installRoot, latest, reason)
  }

  const preparePendingHealthAttempt = async (
    isStopped: () => boolean
  ): Promise<OrcadPendingHealthUpdateState | null> => {
    const state = readOrcadUpdateStateSync(install.installRoot)
    if (state?.phase !== 'pending-health') {
      return null
    }
    const targetPath = safeRealpath(join(install.installRoot, ...state.targetRelease.split('/')))
    if (targetPath !== runningRelease) {
      return null
    }
    if (state.attempts >= 1) {
      await rollbackAfterHealthFailure(
        state,
        'Updated server exited before completing its startup health check.'
      )
      await reexecIfSuperseded(isStopped)
      return null
    }
    const nextState: OrcadPendingHealthUpdateState = { ...state, attempts: state.attempts + 1 }
    await writeOrcadUpdateState(install.installRoot, nextState)
    return nextState
  }

  return {
    isCurrentSuperseded,
    reexecIfSuperseded,
    preparePendingHealthAttempt,
    rollbackAfterHealthFailure
  }
}

export function supervisedOrcadTarballUpdate(
  appRoot: string,
  platform: NodeJS.Platform = process.platform
): SupervisedOrcadTarballUpdate | null {
  if (platform !== 'linux') {
    return null
  }
  const install = detectOrcadTarballInstall(appRoot)
  if (!install) {
    return null
  }
  return createSupervisedOrcadTarballUpdate({
    install,
    argv: process.argv,
    env: process.env,
    execve: execveThisProcess,
    log: (line) => process.stderr.write(`${line}\n`)
  })
}
