import { basename, join } from 'node:path'
import type { ServeSupervisorMessage } from '../../../shared/remote-runtime/serve-supervisor/serve-update-handoff'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  safeRealpath,
  type OrcadTarballInstall
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import { withOrcadInstallLock } from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-lock'
import {
  cleanupAfterHealthyOrcadUpdate,
  pruneOrcadReleases
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-migration'
import {
  clearOrcadUpdateState,
  readOrcadUpdateState,
  rollbackOrcadPendingUpdate
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-update-state'
import type { ServeReadiness } from '../../server/serve-readiness'

export type PendingOrcadUpdateSettlement = {
  outcome: 'none' | 'confirmed' | 'rolled-back'
  /** Background disk cleanup promise (never blocks readiness notification). */
  cleanup: Promise<void>
}

export function evaluateOrcadUpdateHealth(input: {
  readiness: ServeReadiness
  appVersion: string
  targetVersion: string
}): { healthy: true } | { healthy: false; reason: string } {
  if (input.appVersion !== input.targetVersion) {
    return {
      healthy: false,
      reason: `Server booted version ${input.appVersion}; expected ${input.targetVersion}.`
    }
  }
  if (!input.readiness.runtimeId || !input.readiness.boundEndpoint) {
    return { healthy: false, reason: 'Server did not bind its RPC endpoint.' }
  }
  const daemon = input.readiness.health?.terminalDaemon
  if (!daemon || daemon.state !== 'live' || !daemon.ownsFreshSessions || !daemon.selfTest.ok) {
    return {
      healthy: false,
      reason: `Terminal daemon health check failed (state=${daemon?.state ?? 'missing'}, verdict=${daemon?.selfTest.verdict ?? 'missing'}).`
    }
  }
  return { healthy: true }
}

function sendServeReadyMessage(version: string, runtimeId: string): void {
  if (typeof process.send !== 'function' || process.connected === false) {
    return
  }
  const message: ServeSupervisorMessage = { type: 'orca:serve-ready', version, runtimeId }
  try {
    process.send(message)
  } catch {
    // Supervisor exit/disconnect owns recovery; readiness reporting must not throw through startup.
  }
}

/** Verify pending post-update health on startup; acknowledge immediately on pass and clean up in the background. */
export async function settlePendingOrcadUpdateHealth(input: {
  install: OrcadTarballInstall
  readiness: ServeReadiness
  appVersion: string
  requestFailedExit: (reason: string) => void
  notifyReady?: (version: string, runtimeId: string) => void
  protectedVersions?: () => readonly string[]
  shouldContinueCleanup?: () => boolean
  checkAlive?: (pid: number) => boolean
  runCleanup?: (
    installRoot: string,
    activeVersion: string,
    previousVersion?: string,
    options?: {
      protectedVersions?: () => readonly string[]
      shouldContinue?: () => boolean
      checkAlive?: (pid: number) => boolean
    }
  ) => Promise<void>
}): Promise<PendingOrcadUpdateSettlement> {
  const notifyReady = input.notifyReady ?? sendServeReadyMessage
  const runCleanup = input.runCleanup ?? cleanupAfterHealthyOrcadUpdate
  const [state, releaseResolved] = await Promise.all([
    readOrcadUpdateState(input.install.installRoot),
    safeRealpath(input.install.releaseRoot)
  ])
  const targetMatches =
    state?.phase === 'pending-health' &&
    (await safeRealpath(join(input.install.installRoot, ...state.targetRelease.split('/')))) ===
      releaseResolved

  if (!targetMatches) {
    notifyReady(input.appVersion, input.readiness.runtimeId)
    // Reclaim abandoned downloads and deferred flat leftovers (once no flat leases remain) without delaying startup.
    const cleanup = (
      input.install.layout === 'versioned'
        ? runCleanup(input.install.installRoot, input.appVersion, undefined, {
            protectedVersions: input.protectedVersions,
            shouldContinue: input.shouldContinueCleanup,
            checkAlive: input.checkAlive
          })
        : pruneOrcadReleases(input.install.installRoot, {
            activeVersion: input.appVersion,
            protectedVersions: input.protectedVersions,
            shouldContinue: input.shouldContinueCleanup,
            checkAlive: input.checkAlive
          })
    ).catch((error: unknown) => {
      console.warn('[orcad] background release pruning skipped:', error)
    })
    return { outcome: 'none', cleanup }
  }

  const verdict = evaluateOrcadUpdateHealth({
    readiness: input.readiness,
    appVersion: input.appVersion,
    targetVersion: state.targetVersion
  })
  if (!verdict.healthy) {
    console.error(`[orcad] update health check failed: ${verdict.reason}; rolling back`)
    try {
      await withOrcadInstallLock(
        input.install.installRoot,
        async () => {
          const latest = await readOrcadUpdateState(input.install.installRoot)
          if (latest?.phase === 'pending-health' && latest.targetVersion === state.targetVersion) {
            await rollbackOrcadPendingUpdate(input.install.installRoot, latest, verdict.reason)
          }
        },
        { checkAlive: input.checkAlive }
      )
    } catch (error) {
      console.error('[orcad] rollback after failed health check encountered an error:', error)
    }
    input.requestFailedExit(verdict.reason)
    return { outcome: 'rolled-back', cleanup: Promise.resolve() }
  }

  await withOrcadInstallLock(
    input.install.installRoot,
    async () => {
      const latest = await readOrcadUpdateState(input.install.installRoot)
      if (latest?.phase === 'pending-health' && latest.targetVersion === state.targetVersion) {
        await clearOrcadUpdateState(input.install.installRoot)
      }
    },
    { checkAlive: input.checkAlive }
  )
  // Notify before recursive filesystem cleanup so slow disks cannot trigger a false health timeout.
  notifyReady(input.appVersion, input.readiness.runtimeId)
  const cleanup = runCleanup(
    input.install.installRoot,
    input.appVersion,
    basename(state.previousRelease),
    {
      protectedVersions: input.protectedVersions,
      shouldContinue: input.shouldContinueCleanup,
      checkAlive: input.checkAlive
    }
  ).catch((error: unknown) => {
    console.warn('[orcad] post-update cleanup skipped:', error)
  })
  return { outcome: 'confirmed', cleanup }
}

/** Read and clear a one-shot rollback error left by a previous failed update attempt. */
export async function consumePreviousOrcadRollbackStatus(
  install: OrcadTarballInstall
): Promise<UpdateStatus | null> {
  const state = await readOrcadUpdateState(install.installRoot)
  if (state?.phase !== 'rolled-back') {
    return null
  }
  const [previousPath, activePath] = await Promise.all([
    safeRealpath(join(install.installRoot, ...state.previousRelease.split('/'))),
    safeRealpath(install.releaseRoot)
  ])
  if (previousPath !== activePath) {
    return null
  }
  const status: UpdateStatus = {
    state: 'error',
    version: state.targetVersion,
    message: `Update to ${state.targetVersion} failed health check and was rolled back: ${state.reason}`,
    failurePhase: 'install',
    retryable: true
  }
  console.error(`[orcad] ${status.message}`)
  await clearOrcadUpdateState(install.installRoot)
  return status
}
