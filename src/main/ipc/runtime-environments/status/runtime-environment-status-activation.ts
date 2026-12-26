import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { isGatedOffWslHost } from '../../../wsl/host-lifecycle/wsl-host-gate'
import {
  getOwnedRuntimeEnvironmentStatusOwner,
  getRuntimeEnvironmentStatusOwner
} from '../connections/runtime-environment-request-connections'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'

export type SavedRuntimeEnvironmentStatusActivator = {
  activate: (options?: { onlyNew: true }) => Promise<void>
  forget: (environmentId: string) => void
}

/** Opens status for saved servers; `onlyNew` skips ones already seen or owned so a launch opt-out
 *  stays held until its Connect settles and a same-id re-add keeps its socket. */
export function createSavedRuntimeEnvironmentStatusActivator(
  getUserDataPath: () => string,
  isCurrent: () => boolean
): SavedRuntimeEnvironmentStatusActivator {
  const seen = new Set<string>()
  let tail: Promise<void> = Promise.resolve()

  const runPass = async (options?: { onlyNew: true }): Promise<void> => {
    const environments = await listEnvironments(getUserDataPath())
    if (!isCurrent()) {
      return
    }
    const listed = new Set(environments.map((environment) => environment.id))
    for (const id of seen) {
      if (!listed.has(id)) {
        seen.delete(id)
      }
    }
    await Promise.all(
      environments.map(async (environment) => {
        const isNew =
          !seen.has(environment.id) && !getOwnedRuntimeEnvironmentStatusOwner(environment.id)
        seen.add(environment.id)
        if ((isNew || !options?.onlyNew) && !isGatedOffWslHost(environment)) {
          try {
            // Held servers need a disconnected snapshot, but only Connect may start their first probe.
            const heldAtStart = isRuntimeEnvironmentManuallyDisconnected(environment.id)
            const owner = await getRuntimeEnvironmentStatusOwner(getUserDataPath(), environment.id)
            if (
              !heldAtStart &&
              isCurrent() &&
              !isRuntimeEnvironmentManuallyDisconnected(environment.id)
            ) {
              owner.activate()
            }
          } catch (error) {
            seen.delete(environment.id)
            throw error
          }
        }
      })
    )
  }

  return {
    activate: (options) => {
      const next = tail.catch(() => {}).then(() => (isCurrent() ? runPass(options) : undefined))
      tail = next
      return next
    },
    forget: (environmentId) => {
      seen.delete(environmentId)
    }
  }
}
