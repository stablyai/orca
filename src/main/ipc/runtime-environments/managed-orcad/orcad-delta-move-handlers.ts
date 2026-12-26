import { ipcMain } from 'electron'
/** IPC for a host an older build changed after conversion: move its newer projects, or keep the server's. */
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  OrcadDeltaMovePreview,
  OrcadDeltaMoveResult
} from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { requireManagedOrcadInfrastructure } from '../../../managed-server/lifecycle/orcad-managed-runtime-context'
import { ensureOrcadManagedTunnel } from '../../../managed-server/lifecycle/orcad-managed-tunnel'
import {
  keepOrcadServerVersion,
  runOrcadDeltaMove
} from '../../../managed-server/migration/cutover/orcad-migration-delta-move'
import { planOrcadDeltaMove } from '../../../managed-server/migration/cutover/orcad-migration-delta-plan'
import { censusHostRelayTerminalsFor } from '../../../ssh/legacy-relay/endpoints/ssh-host-relay-census-for-target'
import {
  orcadMigrationDestinationFor,
  orcadServerAutomationEnablerFor
} from '../../../managed-server/lifecycle/orcad-runtime-conversion-wiring'
import { enableMovedOrcadAutomationsForTarget } from '../../../persistence/migrating-orcad-catalog/retained-source/orcad-migration-moved-automations'
import { requiredString } from './orcad-runtime-lifecycle-handlers'
import { publishResolvedChangedHostStatus } from './runtime-environment-managed-tunnel'
import { republishSshState } from '../../ssh/ssh-renderer-broadcast'
import { runTargetLifecycle } from '../../../ssh/targets/ssh-target-lifecycle-queue'

export function registerOrcadDeltaMoveHandlers(
  getUserDataPath: () => string,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'runtimeEnvironments:previewOrcadDeltaMove',
    (_event, args: { sshTargetId: string }): OrcadDeltaMovePreview => {
      const { store, target } = requireChangedHost(args)
      const plan = planOrcadDeltaMove(getUserDataPath(), store, target)
      const { sshTargetId, environmentId, added, notReflected, blockers } = plan
      return { sshTargetId, environmentId, added, notReflected, blockers }
    }
  )
  ipc.handle(
    'runtimeEnvironments:moveOrcadDelta',
    async (_event, args: { sshTargetId: string }): Promise<OrcadDeltaMoveResult> => {
      const userDataPath = getUserDataPath()
      const { store, claims, target } = requireChangedHost(args)
      const environment = (await listEnvironments(userDataPath)).find(
        (entry) => entry.id === target.orcadFence?.environmentId
      )
      if (!environment) {
        throw new Error('This host’s Orca server is no longer registered.')
      }
      const result = await runOrcadDeltaMove({
        userDataPath,
        store,
        claims,
        target,
        environment,
        connectDestination: async () =>
          orcadMigrationDestinationFor(
            await ensureOrcadManagedTunnel(userDataPath, environment.id)
          ),
        censusHost: censusHostRelayTerminalsFor(target),
        runTargetLifecycle
      }).catch((error: unknown) => {
        republishSshState(target.id)
        throw error
      })
      if (result.outcome === 'moved') {
        // Tunnel repair may have re-paired the server; read its current credentials.
        const paired = (await listEnvironments(userDataPath)).find(
          (entry) => entry.id === environment.id
        )
        const automationsLeftDisabled = await enableMovedOrcadAutomationsForTarget(
          userDataPath,
          target.id,
          orcadServerAutomationEnablerFor(paired ?? environment)
        ).catch((error: unknown) => {
          console.warn('[ssh] Could not re-enable moved automations:', error)
          return []
        })
        publishResolvedChangedHostStatus(target, environment.id, automationsLeftDisabled)
      } else {
        // The mark was off while the move ran; a status sent then hid the projects still here.
        republishSshState(target.id)
      }
      return result
    }
  )
  ipc.handle(
    'runtimeEnvironments:keepOrcadServerVersion',
    async (_event, args: { sshTargetId: string }): Promise<void> => {
      const { store, claims, target, environmentId } = requireChangedHost(args)
      await runTargetLifecycle(target.id, () =>
        keepOrcadServerVersion({ userDataPath: getUserDataPath(), store, claims, target })
      )
      publishResolvedChangedHostStatus(target, environmentId)
    }
  )
}

function requireChangedHost(args: { sshTargetId: string } | undefined) {
  const sshTargetId = requiredString(args?.sshTargetId, 'SSH target')
  const { targetStore, claims } = requireManagedOrcadInfrastructure()
  const store = targetStore.getOrcadMigrationSource()
  const target = store.getSshTarget(sshTargetId)
  if (!target?.orcadFence?.sourceChangedAt) {
    throw new Error('This SSH host has no changes from an older Orca to resolve.')
  }
  return { store, claims, target, environmentId: target.orcadFence.environmentId }
}
