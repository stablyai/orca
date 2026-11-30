import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  ORCAD_TARBALL_LAUNCHER_REL,
  detectOrcadTarballInstall,
  isStableOrcadLauncher,
  resolveOrcadCurrentReleasePath,
  safeRealpath,
  writeStableOrcadLauncher,
  type OrcadTarballInstall
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import {
  acquireOrcadReleaseLease,
  withOrcadInstallLock
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-lock'
import {
  readOrcadUpdateState,
  type OrcadPendingHealthUpdateState
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-update-state'
import { isProcessAlive } from '../../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import {
  SERVE_SUPERVISOR_APP_ROOT_ENV,
  execveThisProcess
} from '../supervision/serve-supervisor-relocation'
import {
  claimPendingHealthAttemptLocked,
  releasePendingHealthAttemptLocked,
  rollbackAfterHealthFailureLocked,
  rollbackPendingHealthIfActiveLocked,
  rollbackTargetIfPendingLocked,
  type PendingHealthCoordinatorDeps
} from './serve-orcad-pending-health'

const TARGET_PROBE_TIMEOUT_MS = 15_000
export const DEFAULT_ORCAD_UPDATE_HEALTH_TIMEOUT_MS = 60_000
export const ORCAD_TEST_UPDATE_HEALTH_TIMEOUT_ENV = 'ORCA_TEST_ORCAD_UPDATE_HEALTH_TIMEOUT_MS'
export const ORCAD_TARBALL_REEXEC_FROM_ENV = 'ORCA_SERVE_TARBALL_REEXEC_FROM'

export type SupervisedOrcadTarballUpdate = {
  acquireLease: () => Promise<() => Promise<void>>
  isCurrentSuperseded: () => Promise<boolean>
  reexecIfSuperseded: (isStopped: () => boolean) => Promise<string | null>
  preparePendingHealthAttempt: (
    isStopped: () => boolean
  ) => Promise<OrcadPendingHealthUpdateState | null>
  releasePendingHealthAttempt: (state: OrcadPendingHealthUpdateState) => Promise<void>
  rollbackAfterHealthFailure: (
    state: OrcadPendingHealthUpdateState,
    reason: string
  ) => Promise<void>
  rollbackPendingHealthIfActive: (reason: string) => Promise<boolean>
}

export type SupervisedOrcadTarballUpdateDeps = {
  install: OrcadTarballInstall
  argv: readonly string[]
  env: NodeJS.ProcessEnv
  execve: (file: string, args: string[], env: NodeJS.ProcessEnv) => void
  log: (line: string) => void
  probe?: (launcherPath: string, env: NodeJS.ProcessEnv) => Promise<string | null>
  pid?: number
  checkAlive?: (pid: number) => boolean
}

function tarballReexecEnv(env: NodeJS.ProcessEnv, runningRelease: string): NodeJS.ProcessEnv {
  const next = { ...env }
  for (const name of [
    'ELECTRON_RUN_AS_NODE',
    SERVE_SUPERVISOR_APP_ROOT_ENV,
    'ORCA_APP_EXECUTABLE',
    'ORCA_SERVE_RUNTIME'
  ]) {
    delete next[name]
  }
  next[ORCAD_TARBALL_REEXEC_FROM_ENV] = runningRelease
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
  const runningReleasePromise = safeRealpath(install.releaseRoot)
  const stableLauncher = join(install.installRoot, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
  const probe = deps.probe ?? defaultProbeTarget
  const pid = deps.pid ?? process.pid
  const checkAlive = deps.checkAlive ?? isProcessAlive
  const healthDeps: PendingHealthCoordinatorDeps = {
    installRoot: install.installRoot,
    runningRelease: () => runningReleasePromise,
    pid,
    checkAlive,
    log: deps.log
  }
  let reexecAbandoned: boolean | null = null

  const isReexecAbandoned = async (): Promise<boolean> => {
    if (reexecAbandoned === null) {
      // Prevent self-reexec loops if a broken launcher re-enters the exact same release.
      reexecAbandoned = deps.env[ORCAD_TARBALL_REEXEC_FROM_ENV] === (await runningReleasePromise)
    }
    return reexecAbandoned
  }

  const currentDiffersFromRunning = async (): Promise<string | null> => {
    const [current, runningRelease] = await Promise.all([
      resolveOrcadCurrentReleasePath(install.installRoot),
      runningReleasePromise
    ])
    if (current === null || current === runningRelease) {
      return null
    }
    // Manual flat extraction overwrites bin/orca-ide while leaving a stale `current` symlink behind.
    if (install.layout === 'flat' && !(await isStableOrcadLauncher(install.installRoot))) {
      const state = await readOrcadUpdateState(install.installRoot)
      const pendingTarget =
        state?.phase === 'pending-health'
          ? await safeRealpath(join(install.installRoot, ...state.targetRelease.split('/')))
          : null
      if (
        state?.phase !== 'pending-health' ||
        state.fromVersion !== install.version ||
        pendingTarget !== current
      ) {
        return null
      }
    }
    return current
  }

  const isCurrentSuperseded = async (): Promise<boolean> =>
    !(await isReexecAbandoned()) && (await currentDiffersFromRunning()) !== null

  const invokeStableExec = async (
    targetPath: string,
    env: NodeJS.ProcessEnv,
    isStopped: () => boolean
  ): Promise<string> => {
    if (isStopped()) {
      return 'the service is stopping'
    }
    try {
      if (!(await isStableOrcadLauncher(install.installRoot))) {
        await withOrcadInstallLock(
          install.installRoot,
          async () => {
            if (!(await isStableOrcadLauncher(install.installRoot))) {
              await writeStableOrcadLauncher(install.installRoot)
            }
          },
          { pid, checkAlive }
        )
      }
      deps.log(`[serve] Switching supervised Orca server to ${targetPath}.`)
      deps.execve(stableLauncher, [stableLauncher, ...deps.argv.slice(2)], env)
      return 'could not re-exec into the updated Orca release'
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      await rollbackTargetIfPendingLocked(
        healthDeps,
        targetPath,
        `Could not re-exec stable launcher: ${detail}`
      ).catch(() => undefined)
      if ((await currentDiffersFromRunning()) !== null) {
        reexecAbandoned = true
      }
      return detail
    }
  }

  const reexecIfSuperseded = async (isStopped: () => boolean): Promise<string | null> => {
    if (await isReexecAbandoned()) {
      return null
    }
    const current = await currentDiffersFromRunning()
    if (!current) {
      return null
    }
    const env = tarballReexecEnv(deps.env, await runningReleasePromise)
    const targetLauncher = join(current, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
    const probeError = await probe(targetLauncher, env)
    if (probeError) {
      const reason = `New release failed pre-start version check: ${probeError}`
      const rolledBack = await rollbackTargetIfPendingLocked(healthDeps, current, reason)
      if (rolledBack) {
        const afterRollback = await currentDiffersFromRunning()
        if (!afterRollback) {
          return reason
        }
        return invokeStableExec(afterRollback, env, isStopped)
      }
      reexecAbandoned = true
      return `new release launcher failed (${probeError})`
    }
    return invokeStableExec(current, env, isStopped)
  }

  const preparePendingHealthAttempt = async (
    isStopped: () => boolean
  ): Promise<OrcadPendingHealthUpdateState | null> => {
    const outcome = await claimPendingHealthAttemptLocked(healthDeps)
    if (outcome.kind === 'rolled-back') {
      await reexecIfSuperseded(isStopped)
      return null
    }
    return outcome.kind === 'claimed' ? outcome.state : null
  }

  return {
    acquireLease: () => acquireOrcadReleaseLease(install, pid),
    isCurrentSuperseded,
    reexecIfSuperseded,
    preparePendingHealthAttempt,
    releasePendingHealthAttempt: (state) => releasePendingHealthAttemptLocked(healthDeps, state),
    rollbackAfterHealthFailure: (state, reason) =>
      rollbackAfterHealthFailureLocked(healthDeps, state, reason),
    rollbackPendingHealthIfActive: (reason) =>
      rollbackPendingHealthIfActiveLocked(healthDeps, reason)
  }
}

export async function supervisedOrcadTarballUpdate(
  appRoot: string,
  platform: NodeJS.Platform = process.platform
): Promise<SupervisedOrcadTarballUpdate | null> {
  if (platform !== 'linux') {
    return null
  }
  const install = await detectOrcadTarballInstall(appRoot)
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
