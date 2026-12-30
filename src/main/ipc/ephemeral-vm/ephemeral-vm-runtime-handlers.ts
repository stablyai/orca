import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-group'
import type { Store } from '../../persistence/loading-store/store'
import { listCredentialLikeEnvNames } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-env'
import {
  listEphemeralVmRuntimes,
  updateEphemeralVmRuntimeStatus
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import {
  EPHEMERAL_VM_RUNTIMES_CHANGED_CHANNEL,
  onEphemeralVmRuntimesChanged
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-events'
import { listEphemeralVmRuntimesAsync } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import type {
  EphemeralVmCleanupOwner,
  EphemeralVmRuntimeRecord,
  EphemeralVmWorkspaceDeletion
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { cleanupOwnedEphemeralVmRuntime } from '../../ephemeral-vm/owned-runtime-cleanup'
import { findVmKeptAfterDeletion } from '../../ephemeral-vm/remaining-vm-workspaces'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import { stopEphemeralVmRuntimeCleanup } from '../../ephemeral-vm/runtime-cleanup-control'
import {
  buildEphemeralVmRecipeCleanupCommand,
  buildEphemeralVmRecipeCleanupPayload
} from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-lifecycle-payload'
import { getRuntimeRecipeContext } from './ephemeral-vm-recipe-context'
import { ephemeralVmFailure } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { attachEphemeralVmRuntimeToWorkspace } from '../../ephemeral-vm/runtime-attachment'
import { forgetInterruptedEphemeralVmProvision } from '../../ephemeral-vm/runtime-provisioning-persistence'
import { pendingVmCheckouts } from '../../ephemeral-vm/pending-vm-checkouts'
import {
  parsePendingVmCheckouts,
  PENDING_VM_CHECKOUTS_CHANGED_CHANNEL
} from '#shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'

let stopRuntimesChangedBroadcast: (() => void) | null = null
let runtimesChangedBroadcastQueued = false

/** One coalesced signal per tick: a lifecycle op writes the store several times. */
function broadcastEphemeralVmRuntimesChanged(): void {
  if (runtimesChangedBroadcastQueued) {
    return
  }
  runtimesChangedBroadcastQueued = true
  setImmediate(() => {
    runtimesChangedBroadcastQueued = false
    broadcastToAllWindows(EPHEMERAL_VM_RUNTIMES_CHANGED_CHANNEL)
  })
}

export type EphemeralVmCleanupCommandResult = {
  runtimeId: string
  command: string | null
  payloadJson: string
  cleanupDisabled: boolean
  message?: string
}

let detachPendingCheckoutBroadcast: (() => void) | null = null
type PendingCheckoutSender = Parameters<IpcHandleListener>[0]['sender']

const pendingCheckoutSenders = new Map<number, PendingCheckoutSender>()

function broadcastPendingVmCheckouts(): void {
  for (const [id, sender] of pendingCheckoutSenders) {
    try {
      sender.send(PENDING_VM_CHECKOUTS_CHANGED_CHANNEL, pendingVmCheckouts.listExcept(id))
    } catch {
      // A renderer can disappear before send().
    }
  }
}

function trackPendingCheckoutSender(sender: PendingCheckoutSender): void {
  const id = sender.id
  if (pendingCheckoutSenders.has(id)) {
    return
  }
  pendingCheckoutSenders.set(id, sender)
  // A closed or crashed window's hides go with it. A reloaded window publishes an empty set.
  const drop = (): void => {
    pendingCheckoutSenders.delete(id)
    sender.removeListener('destroyed', drop)
    sender.removeListener('render-process-gone', drop)
    pendingVmCheckouts.publish(id, [])
  }
  sender.once('destroyed', drop)
  sender.once('render-process-gone', drop)
}

/** Windows publish the VM checkouts their creates have not adopted yet; every window reads the union. */
function registerPendingVmCheckoutHandlers(ipc: IpcHandleRegistrar): void {
  detachPendingCheckoutBroadcast?.()
  detachPendingCheckoutBroadcast = pendingVmCheckouts.onChanged(broadcastPendingVmCheckouts)
  ipc.handle('ephemeralVm:publishPendingCheckouts', (event, value: unknown): void => {
    trackPendingCheckoutSender(event.sender)
    pendingVmCheckouts.publish(event.sender.id, parsePendingVmCheckouts(value))
  })
  ipc.handle('ephemeralVm:listPendingCheckouts', (event) => {
    trackPendingCheckoutSender(event.sender)
    return pendingVmCheckouts.listExcept(event.sender.id)
  })
}

export function registerEphemeralVmRuntimeHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  registerPendingVmCheckoutHandlers(ipc)
  stopRuntimesChangedBroadcast?.()
  stopRuntimesChangedBroadcast = onEphemeralVmRuntimesChanged(broadcastEphemeralVmRuntimesChanged)

  // Names only: the recipe list warns which credentials scripts inherit, never their values.
  ipc.handle('ephemeralVm:listCredentialEnvNames', () => listCredentialLikeEnvNames(process.env))

  ipc.handle('ephemeralVm:listRuntimes', (_event, workspaceId?: string) =>
    listEphemeralVmRuntimesAsync(getAppEnvironment().getPath('userData'), workspaceId)
  )

  ipc.handle(
    'ephemeralVm:attachWorkspace',
    (_event, args: { runtimeId: string; workspaceId: string }): EphemeralVmRuntimeRecord => {
      return attachEphemeralVmRuntimeToWorkspace({
        userDataPath: getAppEnvironment().getPath('userData'),
        runtimeId: args.runtimeId,
        workspaceId: args.workspaceId
      })
    }
  )

  ipc.handle(
    'ephemeralVm:cleanup',
    async (
      _event,
      args: {
        runtimeId: string
        owner?: EphemeralVmCleanupOwner
        deletion?: EphemeralVmWorkspaceDeletion
      }
    ): Promise<EphemeralVmRuntimeRecord> => {
      const { runtimeId, owner, deletion } = args
      const userDataPath = getAppEnvironment().getPath('userData')
      const kept =
        deletion &&
        (await findVmKeptAfterDeletion(
          userDataPath,
          runtimeId,
          deletion,
          owner?.pairingRevision,
          (environmentId, method, params) =>
            callRuntimeEnvironment(
              getRuntimeEnvironmentRegistryRoot(),
              environmentId,
              method,
              params,
              undefined,
              owner?.pairingRevision ?? undefined
            )
        ))
      if (!kept) {
        return cleanupOwnedEphemeralVmRuntime(store, userDataPath, runtimeId, {
          owner,
          afterWorkspaceDeletion: deletion !== undefined
        })
      }
      return kept.update
        ? updateEphemeralVmRuntimeStatus(userDataPath, runtimeId, kept.update)
        : kept.runtime
    }
  )

  ipc.handle(
    'ephemeralVm:stopCleanup',
    async (_event, args: { runtimeId: string }): Promise<EphemeralVmRuntimeRecord> => {
      const userDataPath = getAppEnvironment().getPath('userData')
      const stopping = stopEphemeralVmRuntimeCleanup({
        userDataPath,
        runtimeId: args.runtimeId
      })
      if (stopping) {
        return (await stopping).runtime
      }

      const runtime = listEphemeralVmRuntimes(userDataPath).find(
        (entry) => entry.id === args.runtimeId
      )
      if (!runtime) {
        throw new Error(`Unknown ephemeral VM runtime: ${args.runtimeId}`)
      }
      if (runtime.cleanupStatus !== 'running') {
        return runtime
      }
      return updateEphemeralVmRuntimeStatus(userDataPath, runtime.id, {
        status: 'cleanup_failed',
        cleanupStatus: 'failed',
        cleanupLastError: ephemeralVmFailure('cleanupInterrupted')
      })
    }
  )

  ipc.handle('ephemeralVm:forgetRuntime', (_event, args: { runtimeId: string }): void => {
    forgetInterruptedEphemeralVmProvision(getAppEnvironment().getPath('userData'), args.runtimeId)
  })

  ipc.handle(
    'ephemeralVm:getCleanupCommand',
    async (_event, args: { runtimeId: string }): Promise<EphemeralVmCleanupCommandResult> => {
      const userDataPath = getAppEnvironment().getPath('userData')
      const resolved = await getRuntimeRecipeContext(store, userDataPath, args.runtimeId)
      const payload = buildEphemeralVmRecipeCleanupPayload({
        recipe: resolved.recipe,
        context: {
          instanceId: resolved.runtime.id,
          recipeId: resolved.runtime.recipeId,
          projectId: resolved.runtime.projectId,
          workspaceId: resolved.runtime.workspaceId,
          workspaceName: resolved.runtime.workspaceName,
          repoPath: resolved.repoPath
        },
        recipeResult: resolved.runtime.recipeResult
      })
      const payloadJson = JSON.stringify(payload, null, 2)
      if (resolved.recipe.destroyDisabled || !resolved.recipe.destroy) {
        return {
          runtimeId: resolved.runtime.id,
          command: null,
          payloadJson,
          cleanupDisabled: true,
          message: 'Destroy is disabled for this recipe.'
        }
      }
      return {
        runtimeId: resolved.runtime.id,
        command: buildEphemeralVmRecipeCleanupCommand({
          destroyCommand: resolved.recipe.destroy,
          payload
        }),
        payloadJson,
        cleanupDisabled: false
      }
    }
  )
}
