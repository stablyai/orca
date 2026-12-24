import { app, BrowserWindow, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { listCredentialLikeEnvNames } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-env'
import {
  listEphemeralVmRuntimes,
  updateEphemeralVmRuntimeStatus
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store'
import {
  EPHEMERAL_VM_RUNTIMES_CHANGED_CHANNEL,
  onEphemeralVmRuntimesChanged
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-events'
import { listWorkspaceVmRuntimes } from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import type {
  EphemeralVmCleanupOwner,
  EphemeralVmRuntimeRecord
} from '../../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import {
  assertEphemeralVmCleanupAllowed,
  cleanupOwnedEphemeralVmRuntime,
  stoppedCleanup
} from '../../ephemeral-vm/owned-runtime-cleanup'
import {
  queueEphemeralVmRuntimeCleanup,
  stopEphemeralVmRuntimeCleanup
} from '../../ephemeral-vm/runtime-cleanup-control'
import {
  buildEphemeralVmRecipeCleanupCommand,
  buildEphemeralVmRecipeCleanupPayload
} from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-lifecycle-payload'
import { getRuntimeRecipeContext } from './ephemeral-vm-recipe-context'
import { ephemeralVmFailure } from '../../../shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { attachEphemeralVmRuntimeToWorkspace } from '../../ephemeral-vm/runtime-attachment'
import { forgetInterruptedEphemeralVmProvision } from '../../ephemeral-vm/runtime-provisioning-persistence'
import { pendingVmCheckouts } from '../../ephemeral-vm/pending-vm-checkouts'
import {
  parsePendingVmCheckouts,
  PENDING_VM_CHECKOUTS_CHANGED_CHANNEL
} from '../../../shared/remote-runtime/ephemeral-vm-store/pending-vm-checkouts'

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
    for (const window of BrowserWindow.getAllWindows()) {
      if (window.isDestroyed()) {
        continue
      }
      try {
        window.webContents.send(EPHEMERAL_VM_RUNTIMES_CHANGED_CHANNEL)
      } catch {
        // A renderer can disappear between isDestroyed() and send().
      }
    }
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
const pendingCheckoutOwners = new Set<number>()

function broadcastPendingVmCheckouts(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(
        PENDING_VM_CHECKOUTS_CHANGED_CHANNEL,
        pendingVmCheckouts.listExcept(window.webContents.id)
      )
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}

/** Windows publish the VM checkouts their creates have not adopted yet; every window reads the union. */
function registerPendingVmCheckoutHandlers(ipc: IpcHandleRegistrar): void {
  if (ipc === ipcMain) {
    ipcMain.removeHandler('ephemeralVm:publishPendingCheckouts')
    ipcMain.removeHandler('ephemeralVm:listPendingCheckouts')
  }
  detachPendingCheckoutBroadcast?.()
  detachPendingCheckoutBroadcast = pendingVmCheckouts.onChanged(broadcastPendingVmCheckouts)
  ipc.handle('ephemeralVm:publishPendingCheckouts', (event, value: unknown): void => {
    const sender = event.sender
    const ownerId = sender.id
    if (!pendingCheckoutOwners.has(ownerId)) {
      pendingCheckoutOwners.add(ownerId)
      // A closed or crashed window's creates cannot finish; its hides go with it. A reloaded
      // window publishes its empty set when it starts.
      const drop = (): void => {
        pendingCheckoutOwners.delete(ownerId)
        sender.removeListener('destroyed', drop)
        sender.removeListener('render-process-gone', drop)
        pendingVmCheckouts.publish(ownerId, [])
      }
      sender.once('destroyed', drop)
      sender.once('render-process-gone', drop)
    }
    pendingVmCheckouts.publish(ownerId, parsePendingVmCheckouts(value))
  })
  ipc.handle('ephemeralVm:listPendingCheckouts', (event) =>
    pendingVmCheckouts.listExcept(event.sender.id)
  )
}

export function registerEphemeralVmRuntimeHandlers(
  store: Store,
  ipc: IpcHandleRegistrar,
  runtime: OrcaRuntimeService
): void {
  registerPendingVmCheckoutHandlers(ipc)
  if (ipc === ipcMain) {
    ipcMain.removeHandler('ephemeralVm:attachWorkspace')
    ipcMain.removeHandler('ephemeralVm:listRuntimes')
    ipcMain.removeHandler('ephemeralVm:cleanup')
    ipcMain.removeHandler('ephemeralVm:stopCleanup')
    ipcMain.removeHandler('ephemeralVm:forgetRuntime')
    ipcMain.removeHandler('ephemeralVm:getCleanupCommand')
    ipcMain.removeHandler('ephemeralVm:listCredentialEnvNames')
  }
  stopRuntimesChangedBroadcast?.()
  stopRuntimesChangedBroadcast = onEphemeralVmRuntimesChanged(broadcastEphemeralVmRuntimesChanged)

  // Names only: the recipe list warns which credentials scripts inherit, never their values.
  ipc.handle('ephemeralVm:listCredentialEnvNames', () => listCredentialLikeEnvNames(process.env))

  ipc.handle('ephemeralVm:listRuntimes', (_event, workspaceId?: string) => {
    const path = app.getPath('userData')
    return workspaceId === undefined
      ? listEphemeralVmRuntimes(path)
      : listWorkspaceVmRuntimes(path, workspaceId)
  })

  ipc.handle(
    'ephemeralVm:attachWorkspace',
    (_event, args: { runtimeId: string; workspaceId: string }): EphemeralVmRuntimeRecord => {
      return attachEphemeralVmRuntimeToWorkspace({
        userDataPath: app.getPath('userData'),
        runtimeId: args.runtimeId,
        workspaceId: args.workspaceId
      })
    }
  )

  const requireRuntime = (userDataPath: string, runtimeId: string): EphemeralVmRuntimeRecord => {
    const record = listEphemeralVmRuntimes(userDataPath).find((entry) => entry.id === runtimeId)
    if (!record) {
      throw new Error(`Unknown ephemeral VM runtime: ${runtimeId}`)
    }
    return record
  }

  ipc.handle(
    'ephemeralVm:cleanup',
    async (
      _event,
      { runtimeId, owner }: { runtimeId: string; owner?: EphemeralVmCleanupOwner }
    ): Promise<EphemeralVmRuntimeRecord> => {
      const userDataPath = app.getPath('userData')
      const record = requireRuntime(userDataPath, runtimeId)
      if (owner && record.workspaceId !== owner.workspaceId) {
        throw new Error('VM workspace ownership changed before cleanup.')
      }
      // A live create could finish while cleanup waits behind a workspace operation.
      assertEphemeralVmCleanupAllowed(record)
      const workspaceId = owner?.workspaceId ?? record.workspaceId
      return queueEphemeralVmRuntimeCleanup({
        userDataPath,
        runtimeId,
        enqueue: (cleanup) =>
          workspaceId ? runtime.destroyWorkspaceVm(workspaceId, cleanup) : cleanup(),
        run: (signal) =>
          cleanupOwnedEphemeralVmRuntime(store, userDataPath, runtimeId, owner, signal),
        stopped: () => stoppedCleanup(record)
      })
    }
  )

  ipc.handle(
    'ephemeralVm:stopCleanup',
    async (_event, args: { runtimeId: string }): Promise<EphemeralVmRuntimeRecord> => {
      const userDataPath = app.getPath('userData')
      const stopping = stopEphemeralVmRuntimeCleanup({
        userDataPath,
        runtimeId: args.runtimeId
      })
      if (stopping) {
        return (await stopping).runtime
      }

      const runtime = requireRuntime(userDataPath, args.runtimeId)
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
    forgetInterruptedEphemeralVmProvision(app.getPath('userData'), args.runtimeId)
  })

  ipc.handle(
    'ephemeralVm:getCleanupCommand',
    async (_event, args: { runtimeId: string }): Promise<EphemeralVmCleanupCommandResult> => {
      const userDataPath = app.getPath('userData')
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
