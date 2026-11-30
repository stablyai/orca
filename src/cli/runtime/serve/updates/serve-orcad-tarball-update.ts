import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  ORCAD_TARBALL_LAUNCHER_REL,
  detectOrcadTarballInstall,
  isStableOrcadLauncherSync,
  resolveOrcadCurrentReleasePath,
  safeRealpathSync,
  writeStableOrcadLauncher,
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
export const ORCAD_TARBALL_REEXEC_FROM_ENV = 'ORCA_SERVE_TARBALL_REEXEC_FROM'

export type SupervisedOrcadTarballUpdate = {
  isCurrentSuperseded: () => boolean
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
  const runningRelease = safeRealpathSync(install.releaseRoot)
  const stableLauncher = join(install.installRoot, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
  const probe = deps.probe ?? defaultProbeTarget
  // Prevent self-reexec loops if a broken launcher re-enters the exact same release.
  let reexecAbandoned = deps.env[ORCAD_TARBALL_REEXEC_FROM_ENV] === runningRelease

  const currentDiffersFromRunning = (): string | null => {
    const current = resolveOrcadCurrentReleasePath(install.installRoot)
    if (current === null || current === runningRelease) {
      return null
    }
    // Manual flat extraction overwrites bin/orca-ide while leaving a stale `current` symlink behind.
    if (install.layout === 'flat' && !isStableOrcadLauncherSync(install.installRoot)) {
      const state = readOrcadUpdateStateSync(install.installRoot)
      const pendingMatchesCurrent =
        state?.phase === 'pending-health' &&
        state.fromVersion === install.version &&
        safeRealpathSync(join(install.installRoot, ...state.targetRelease.split('/'))) === current
      if (!pendingMatchesCurrent) {
        return null
      }
    }
    return current
  }

  const isCurrentSuperseded = (): boolean =>
    !reexecAbandoned && currentDiffersFromRunning() !== null

  const rollbackTargetIfPending = async (targetPath: string, reason: string): Promise<boolean> => {
    const state = readOrcadUpdateStateSync(install.installRoot)
    if (state?.phase !== 'pending-health') {
      return false
    }
    const stateTarget = safeRealpathSync(
      join(install.installRoot, ...state.targetRelease.split('/'))
    )
    if (stateTarget !== targetPath) {
      return false
    }
    deps.log(`[serve] ${reason}; rolling back to ${state.fromVersion}.`)
    await rollbackOrcadPendingUpdate(install.installRoot, state, reason)
    return true
  }

  const invokeStableExec = async (
    targetPath: string,
    env: NodeJS.ProcessEnv,
    isStopped: () => boolean
  ): Promise<string> => {
    if (isStopped()) {
      return 'the service is stopping'
    }
    try {
      if (!isStableOrcadLauncherSync(install.installRoot)) {
        // Recover from a flat migration interrupted between creating `current` and writing `bin/orca-ide`.
        await writeStableOrcadLauncher(install.installRoot)
      }
      deps.log(`[serve] Switching supervised Orca server to ${targetPath}.`)
      deps.execve(stableLauncher, [stableLauncher, ...deps.argv.slice(2)], env)
      return 'could not re-exec into the updated Orca release'
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      await rollbackTargetIfPending(
        targetPath,
        `Could not re-exec stable launcher: ${detail}`
      ).catch(() => undefined)
      if (currentDiffersFromRunning() !== null) {
        reexecAbandoned = true
      }
      return detail
    }
  }

  const reexecIfSuperseded = async (isStopped: () => boolean): Promise<string | null> => {
    if (reexecAbandoned) {
      return null
    }
    const current = currentDiffersFromRunning()
    if (!current) {
      return null
    }
    const env = tarballReexecEnv(deps.env, runningRelease)
    const targetLauncher = join(current, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
    const probeError = await probe(targetLauncher, env)
    if (probeError) {
      const reason = `New release failed pre-start version check: ${probeError}`
      const rolledBack = await rollbackTargetIfPending(current, reason)
      if (rolledBack) {
        const afterRollback = currentDiffersFromRunning()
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

  const rollbackPendingHealthIfActive = async (reason: string): Promise<boolean> => {
    const state = readOrcadUpdateStateSync(install.installRoot)
    if (state?.phase !== 'pending-health') {
      return false
    }
    const targetPath = safeRealpathSync(
      join(install.installRoot, ...state.targetRelease.split('/'))
    )
    if (targetPath !== runningRelease) {
      return false
    }
    await rollbackAfterHealthFailure(state, reason)
    return true
  }

  const preparePendingHealthAttempt = async (
    isStopped: () => boolean
  ): Promise<OrcadPendingHealthUpdateState | null> => {
    const state = readOrcadUpdateStateSync(install.installRoot)
    if (state?.phase !== 'pending-health') {
      return null
    }
    const targetPath = safeRealpathSync(
      join(install.installRoot, ...state.targetRelease.split('/'))
    )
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

  const releasePendingHealthAttempt = async (
    state: OrcadPendingHealthUpdateState
  ): Promise<void> => {
    const latest = readOrcadUpdateStateSync(install.installRoot)
    if (
      latest?.phase !== 'pending-health' ||
      latest.targetVersion !== state.targetVersion ||
      latest.attempts <= 0
    ) {
      return
    }
    await writeOrcadUpdateState(install.installRoot, {
      ...latest,
      attempts: latest.attempts - 1
    })
  }

  return {
    isCurrentSuperseded,
    reexecIfSuperseded,
    preparePendingHealthAttempt,
    releasePendingHealthAttempt,
    rollbackAfterHealthFailure,
    rollbackPendingHealthIfActive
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
