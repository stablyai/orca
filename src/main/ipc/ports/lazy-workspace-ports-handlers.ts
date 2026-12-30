import {
  WORKSPACE_PORT_ADVERTISED_URL_CHANGED_CHANNEL,
  WORKSPACE_PORT_IPC_CHANNELS
} from '#shared/backend/backend-terminal-ipc-channels'
import type { WorkspacePortAdvertisedUrlChangedEvent } from '#shared/workspace/ports/workspace-ports'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import type { Store } from '../../persistence/loading-store/store'
import { advertisedUrlWatcher, type AdvertisedUrlWatcher } from '../../ports/advertised-url-watcher'
import { registerLazyIpcGroup, type IpcHandleRegistrar } from '../lazy-ipc-group'

export type LazyWorkspacePortRegistrar = IpcHandleRegistrar & {
  removeHandler?: (channel: string) => void
}

type WorkspacePortHandlersOptions = {
  advertisedUrlEvents?: Pick<AdvertisedUrlWatcher, 'onDidChange'>
  broadcast?: (event: WorkspacePortAdvertisedUrlChangedEvent) => void
  protectedPids?: readonly number[]
}

let unsubscribeAdvertisedUrlChanges: (() => void) | null = null

export function registerLazyWorkspacePortHandlers(
  store: Store,
  registrar: LazyWorkspacePortRegistrar,
  options: WorkspacePortHandlersOptions = {}
): () => void {
  const advertisedUrlEvents = options.advertisedUrlEvents ?? advertisedUrlWatcher
  const broadcast =
    options.broadcast ??
    ((event: WorkspacePortAdvertisedUrlChangedEvent) =>
      broadcastToAllWindows(WORKSPACE_PORT_ADVERTISED_URL_CHANGED_CHANNEL, event))
  let disposed = false

  unsubscribeAdvertisedUrlChanges?.()
  const unsubscribe = advertisedUrlEvents.onDidChange((event) => {
    if (disposed) {
      return
    }
    if ('kind' in event) {
      broadcast(event)
      return
    }
    void import('../../ports/workspace-port-ownership')
      .then(({ hasStoreWorkspacePortProbe }) => {
        if (disposed || !hasStoreWorkspacePortProbe(store, event.worktreeId)) {
          return
        }
        broadcast(event)
      })
      .catch(() => undefined)
  })
  unsubscribeAdvertisedUrlChanges = unsubscribe

  for (const channel of WORKSPACE_PORT_IPC_CHANNELS) {
    registrar.removeHandler?.(channel)
  }
  registerLazyIpcGroup(registrar, WORKSPACE_PORT_IPC_CHANNELS, async (ipc) => {
    const { registerWorkspacePortIpcHandlers } = await import('./workspace-ports')
    registerWorkspacePortIpcHandlers(store, ipc, options.protectedPids)
  })

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    if (unsubscribeAdvertisedUrlChanges === unsubscribe) {
      unsubscribeAdvertisedUrlChanges = null
    }
    unsubscribe()
    for (const channel of WORKSPACE_PORT_IPC_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
  }
}
