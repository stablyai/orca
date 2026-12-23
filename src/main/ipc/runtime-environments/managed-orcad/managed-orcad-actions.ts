import {
  captureRuntimeEnvironmentBrowserRetirement,
  holdRuntimeEnvironmentBrowserAdmission
} from '../connections/runtime-environment-browser-retirement'
import {
  finishOrcadUpdateTransportRepair,
  getOrcadUpdateTransportRepair,
  noteOrcadUpdateTransportRepair
} from '../../../managed-server/lifecycle/orcad-update-transport-repair'
import {
  cancelManagedOrcadStop,
  forgetManagedOrcadEnvironment,
  forgetRedundantManagedOrcadEnvironment,
  stopManagedOrcadEnvironment
} from '../../../managed-server/lifecycle/orcad-runtime-decommission'
import { getManagedOrcadRuntimeStatus } from '../../../managed-server/lifecycle/orcad-runtime-status'
import { recoverManagedOrcadEnvironment } from '../../../managed-server/lifecycle/orcad-managed-recovery'
import { rollbackManagedOrcadEnvironment } from '../../../managed-server/lifecycle/orcad-managed-rollback'
import { updateManagedOrcadEnvironment } from '../../../managed-server/lifecycle/orcad-runtime-maintenance'
import {
  getOrcadSshDeployment,
  getPreferredPairedRuntimeConnection
} from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { sharedControlReachedRuntime } from '../connections/runtime-environment-connection-caches'
import { getRuntimeEnvironmentTransportGeneration } from '../connections/runtime-environment-transport-generation'
import type {
  OrcadManagedRestartResult,
  OrcadManagedStaleLockReclaimRequest,
  OrcadManagedStaleLockReclaimResult
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { restartManagedOrcadEnvironment } from '../../../managed-server/lifecycle/orcad-managed-launch-session'
import { forgetManagedOrcadAutomaticFailures } from '../../../managed-server/lifecycle/orcad-managed-loaded-state'
import { runManagedOrcadStaleLockReclaim } from '../../../managed-server/lifecycle/orcad-managed-stale-lock-reclaim'
import { clearLaunchSessionNote } from './runtime-environment-managed-tunnel'
import { forgetLaunchSessionVerdict } from '../../ssh/ssh-host-launch-session-note'
import {
  liftUserHoldsForServerAction,
  resumeRuntimeEnvironmentStatus
} from '../../ssh/ssh-host-user-disconnect'
import { releaseUnlinkedHostTransport } from '../../ssh/ssh-session-teardown'
import { forgetWslHostEnvironment } from '../../wsl/wsl-host-forget'
import type { ManagedServerActions } from '../../../runtime/hosts/management/managed-server-actions-registry'
import {
  retireRemovedRuntimeEnvironment,
  type RemovedServerStore
} from '../catalog/runtime-environment-removal-cleanup'

export type ManagedOrcadActionOptions = {
  getUserDataPath: () => string
  getActiveEnvironmentId: () => string | null | undefined
  invalidateTransport: (
    environmentId: string,
    retireBrowserRoutes?: () => Promise<void>
  ) => Promise<void> | void
  clearHostServerNotes: (sshTargetId: string, environmentId: string) => void
  clearHostServerStatus: (sshTargetId: string) => void
  store: RemovedServerStore
}

export function createManagedOrcadActions(
  options: ManagedOrcadActionOptions
): ManagedServerActions {
  const userDataPath = options.getUserDataPath
  const unlinkPolicy = {
    isActiveEnvironment: (environmentId: string) =>
      options.getActiveEnvironmentId() === environmentId,
    retireLocalState: (environmentId: string) =>
      retireRemovedRuntimeEnvironment(
        environmentId,
        options.invalidateTransport,
        options.store,
        userDataPath()
      ),
    releaseHostTransport: releaseUnlinkedHostTransport
  }
  return {
    status: (selector, options) =>
      getManagedOrcadRuntimeStatus(userDataPath(), selector, undefined, options),
    update: (selector, force, pastLiveTerminals, endInProcessTerminals) =>
      asExplicitServerAction(userDataPath(), selector, async () => {
        return applyManagedOrcadUpdate(options, {
          selector,
          force,
          pastLiveTerminals,
          endInProcessTerminals
        })
      }),
    rollback: (selector) =>
      asExplicitServerAction(userDataPath(), selector, async () => {
        const result = await rollbackManagedOrcadEnvironment(userDataPath(), { selector })
        if (result.outcome === 'rolled-back') {
          await options.invalidateTransport(result.environment.id)
        }
        return result
      }),
    recover: (selector, acceptChangedState) =>
      asExplicitServerAction(userDataPath(), selector, async () => {
        const result = await recoverManagedOrcadEnvironment(userDataPath(), {
          selector,
          acceptChangedState: acceptChangedState === true
        })
        if (result.outcome === 'recovered' && result.activeVersion) {
          await options.invalidateTransport(result.environment.id)
        }
        return result
      }),
    stop: async (selector) => {
      const result = await stopManagedOrcadEnvironment(userDataPath(), { selector }, unlinkPolicy)
      if (result.outcome === 'unlinked') {
        options.clearHostServerStatus(result.sshTargetId)
      }
      return result
    },
    cancelStop: async (selector) => await cancelManagedOrcadStop(userDataPath(), { selector }),
    forget: async (selector) => {
      const wslHost = await forgetWslHostEnvironment(userDataPath(), selector, unlinkPolicy)
      if (wslHost) {
        return wslHost
      }
      const result = await forgetManagedOrcadEnvironment(userDataPath(), { selector }, unlinkPolicy)
      if (result.outcome === 'forgotten' && result.sshTargetId) {
        options.clearHostServerStatus(result.sshTargetId)
      }
      return result
    },
    forgetRedundant: async (selector) => {
      const result = await forgetRedundantManagedOrcadEnvironment(
        userDataPath(),
        { selector },
        unlinkPolicy
      )
      if (result.outcome === 'forgotten' && result.sshTargetId) {
        options.clearHostServerStatus(result.sshTargetId)
      }
      return result
    }
  }
}

export async function restartManagedOrcad(
  options: ManagedOrcadActionOptions,
  selector: string
): Promise<OrcadManagedRestartResult> {
  return asExplicitServerAction(options.getUserDataPath(), selector, async () => {
    const result = await restartManagedOrcadEnvironment(options.getUserDataPath(), selector)
    if (result.outcome === 'restarted') {
      await reconnectRestartedManagedOrcad(options, result.environmentId)
    }
    return result
  })
}

export async function reclaimManagedOrcadStaleLock(
  options: ManagedOrcadActionOptions,
  selector: string,
  request: OrcadManagedStaleLockReclaimRequest
): Promise<OrcadManagedStaleLockReclaimResult> {
  const result = await runManagedOrcadStaleLockReclaim(options.getUserDataPath(), selector, request)
  // Reconnect also replaces stale-lock feedback when no process had started.
  if (result.status === 'reclaimed') {
    await reconnectRestartedManagedOrcad(options, result.environmentId)
  }
  return result
}

async function reconnectRestartedManagedOrcad(
  options: ManagedOrcadActionOptions,
  environmentId: string
): Promise<void> {
  await options.invalidateTransport(environmentId)
  const environment = await resolveEnvironment(options.getUserDataPath(), environmentId)
  const targetId = getOrcadSshDeployment(environment)?.sshTargetId
  if (targetId) {
    options.clearHostServerNotes(targetId, environmentId)
    forgetLaunchSessionVerdict(targetId)
    clearLaunchSessionNote(targetId, environmentId)
  }
}

/** A user's Update, Rollback, Recover or Restart is a Connect: it re-arms automatic starts and lifts a Disconnect. */

export async function applyManagedOrcadUpdate(
  options: ManagedOrcadActionOptions,
  args: Parameters<typeof updateManagedOrcadEnvironment>[1]
) {
  const userDataPath = options.getUserDataPath()
  const releaseBrowserAdmission = new Map<string, () => void>()
  let verifiedRuntimeId: string | undefined
  try {
    const result = await updateManagedOrcadEnvironment(userDataPath, {
      ...args,
      onVerifiedRuntime: (runtimeId) => {
        verifiedRuntimeId = runtimeId
      },
      prepareTransportRepair: (id) => {
        if (!releaseBrowserAdmission.has(id)) {
          releaseBrowserAdmission.set(id, holdRuntimeEnvironmentBrowserAdmission(id))
        }
        const generation = getRuntimeEnvironmentTransportGeneration(id)
        const retireBrowserRoutes = captureRuntimeEnvironmentBrowserRetirement(id)
        return () =>
          noteOrcadUpdateTransportRepair(userDataPath, id, generation, retireBrowserRoutes)
      }
    })
    if (result.outcome !== 'deferred') {
      const id = result.environment.id
      const repair = getOrcadUpdateTransportRepair(userDataPath, id)
      if (repair) {
        const retireBrowserRoutes = async () => {
          for (const result of await Promise.allSettled(
            repair.browserRetirements.map((retire) => retire())
          )) {
            if (result.status === 'rejected') {
              console.warn('[managed-orcad] Browser route retirement failed:', result.reason)
            }
          }
        }
        const current = await resolveEnvironment(userDataPath, id)
        const successor = verifiedRuntimeId
          ? sharedControlReachedRuntime(
              id,
              getPreferredPairedRuntimeConnection(current),
              verifiedRuntimeId
            )
          : undefined
        const invalidate =
          getOrcadUpdateTransportRepair(userDataPath, id) === repair &&
          (successor === false ||
            (successor === undefined &&
              repair.generation === getRuntimeEnvironmentTransportGeneration(id)))
        await (invalidate
          ? options.invalidateTransport(id, retireBrowserRoutes)
          : retireBrowserRoutes())
        finishOrcadUpdateTransportRepair(userDataPath, id, repair)
      }
      const targetId = getOrcadSshDeployment(result.environment)?.sshTargetId
      if (targetId) {
        options.clearHostServerNotes(targetId, id)
      }
    }
    return result
  } finally {
    for (const release of releaseBrowserAdmission.values()) {
      release()
    }
  }
}

async function asExplicitServerAction<T>(
  userDataPath: string,
  selector: string,
  action: () => Promise<T>
): Promise<T> {
  let lifted: string[] = []
  try {
    const environment = await resolveEnvironment(userDataPath, selector)
    forgetManagedOrcadAutomaticFailures(userDataPath, environment.id)
    lifted = await liftUserHoldsForServerAction(environment)
  } catch {
    // An unknown selector fails in the action itself with its own error.
  }
  try {
    // `action` includes its transport invalidation, so resumed status never probes the old transport.
    return await action()
  } finally {
    await resumeLiftedStatus(lifted)
  }
}

async function resumeLiftedStatus(environmentIds: readonly string[]): Promise<void> {
  try {
    await resumeRuntimeEnvironmentStatus(environmentIds)
  } catch (error) {
    // A server removed during the action has no status to resume; keep the action's own result.
    console.warn('[managed-orcad] Could not resume status after an explicit action:', error)
  }
}
