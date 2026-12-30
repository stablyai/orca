import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { ManagedServerUpdateDeps } from './managed-server-update-check'
import { followLinuxServerSelection } from '../../managed-server/lifecycle/orcad-bun-after-connect'
import {
  requireManagedOrcadEnvironment,
  requireManagedOrcadTargetStore,
  resolveLinkedOrcadContext
} from '../../managed-server/lifecycle/orcad-managed-runtime-context'
import {
  orcadUpdateFailedThisLaunch,
  recordOrcadUpdateFailedThisLaunch
} from '../../managed-server/lifecycle/updates/orcad-managed-update-failure-memory'

export function managedServerUpdateDeps(userDataPath: string): ManagedServerUpdateDeps {
  const registry = requireManagedOrcadTargetStore()
  const appVersion = getAppEnvironment().getVersion()
  return {
    // Only managed orcad hosts update; keep the deploy/install stack out of eager main.
    autoUpdate: async (environmentId, options) => {
      const { autoUpdateManagedOrcadEnvironment } =
        await import('../../managed-server/lifecycle/updates/orcad-managed-auto-update')
      const outcome = await autoUpdateManagedOrcadEnvironment(userDataPath, {
        environmentId,
        appVersion,
        ...options
      })
      await followLinuxServerSelection({
        environmentId,
        withContext: async (run) => {
          const { environment, deployment } = await requireManagedOrcadEnvironment(
            userDataPath,
            environmentId
          )
          await run(await resolveLinkedOrcadContext(environment, deployment))
        }
      })
      return outcome
    },
    finishInterruptedUpdate: async (environmentId) => {
      const { finishAnsweringManagedOrcadUpdate } =
        await import('../../managed-server/lifecycle/updates/orcad-managed-update-finish')
      await finishAnsweringManagedOrcadUpdate(userDataPath, environmentId)
    },
    // Re-read the store: caller snapshots may predate an overlapping check's failure.
    recordedUpdateFailure: (target) => {
      const failure = (registry.getTarget(target.id) ?? target).managedServerUpdateFailure
      return failure?.appVersion === appVersion ? failure.reason : null
    },
    // Only attempted failures suppress retry; keep launch-only state out of peer-published SshTarget.
    failedThisLaunch: (target) => orcadUpdateFailedThisLaunch({ kind: 'ssh', id: target.id }),
    recordUpdateFailure: (target, reason) => {
      recordOrcadUpdateFailedThisLaunch(
        { kind: 'ssh', id: target.id },
        { code: 'orcad_update_failed', reason }
      )
      registry.updateTarget(target.id, { managedServerUpdateFailure: { reason, appVersion } })
    },
    clearUpdateFailure: (target) => {
      registry.updateTarget(target.id, { managedServerUpdateFailure: undefined })
    }
  }
}
