import { basename, join } from 'node:path'
import type { ServeSupervisorMessage } from '../../../shared/remote-runtime/serve-supervisor/serve-update-handoff'
import {
  safeRealpathSync,
  type OrcadTarballInstall
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import {
  cleanupAfterHealthyOrcadUpdate,
  pruneOrcadReleases
} from '../../../shared/remote-runtime/orcad-distribution/orcad-tarball-migration'
import {
  clearOrcadUpdateState,
  readOrcadUpdateStateSync,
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
  runCleanup?: (
    installRoot: string,
    activeVersion: string,
    previousVersion?: string,
    options?: {
      protectedVersions?: () => readonly string[]
      shouldContinue?: () => boolean
    }
  ) => Promise<void>
}): Promise<PendingOrcadUpdateSettlement> {
  const notifyReady = input.notifyReady ?? sendServeReadyMessage
  const runCleanup = input.runCleanup ?? cleanupAfterHealthyOrcadUpdate
  const state = readOrcadUpdateStateSync(input.install.installRoot)
  const targetMatches =
    state?.phase === 'pending-health' &&
    safeRealpathSync(join(input.install.installRoot, ...state.targetRelease.split('/'))) ===
      safeRealpathSync(input.install.releaseRoot)

  if (!targetMatches) {
    notifyReady(input.appVersion, input.readiness.runtimeId)
    // Reclaim abandoned uninstalled downloads from previous sessions without delaying startup.
    const cleanup = pruneOrcadReleases(input.install.installRoot, {
      activeVersion: input.appVersion,
      protectedVersions: input.protectedVersions,
      shouldContinue: input.shouldContinueCleanup
    }).catch((error: unknown) => {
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
      await rollbackOrcadPendingUpdate(input.install.installRoot, state, verdict.reason)
    } catch (error) {
      console.error('[orcad] rollback after failed health check encountered an error:', error)
    }
    input.requestFailedExit(verdict.reason)
    return { outcome: 'rolled-back', cleanup: Promise.resolve() }
  }

  await clearOrcadUpdateState(input.install.installRoot)
  // Notify before recursive filesystem cleanup so slow disks cannot trigger a false health timeout.
  notifyReady(input.appVersion, input.readiness.runtimeId)
  const cleanup = runCleanup(
    input.install.installRoot,
    input.appVersion,
    basename(state.previousRelease),
    {
      protectedVersions: input.protectedVersions,
      shouldContinue: input.shouldContinueCleanup
    }
  ).catch((error: unknown) => {
    console.warn('[orcad] post-update cleanup skipped:', error)
  })
  return { outcome: 'confirmed', cleanup }
}
