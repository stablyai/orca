import { registerLazyBackendIpcGroup } from './backend-core-ipc-host'
import type { BackendCoreIpcHostSendChannel } from '../../shared/backend/backend-runtime-contract'
import {
  setFullWindowBroadcaster,
  setFullWindowLiveChecker
} from '../host/full-window-broadcast-port'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { registerCatalogHandlers } from '../ipc/repos/register-catalog-handlers'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { installProjectRuntimeGitRouter } from '../workspaces/execution-host/project-runtime-git-router'

export function registerBackendCatalogIpcHandlers(options: {
  registrar: IpcHandleRegistrar
  store: Store
  runtime: OrcaRuntimeService
  hasLiveDesktopRenderer: () => boolean
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void>
}): () => void {
  const { registrar, store, runtime, hasLiveDesktopRenderer, hostSend } = options
  installProjectRuntimeGitRouter(store)
  setFullWindowLiveChecker(hasLiveDesktopRenderer)
  setFullWindowBroadcaster((_fallback, channel, ...args) => {
    if (channel !== 'repos:changed' && channel !== 'sparsePresets:changed') {
      return 0
    }
    void hostSend(null, channel, args)
    return hasLiveDesktopRenderer() ? 1 : 0
  })
  runtime.setCatalogDesktopSink({ reposChanged: () => void hostSend(null, 'repos:changed', []) })
  registerCatalogHandlers(null, store, runtime, registrar, (channels, load) =>
    registerLazyBackendIpcGroup(registrar, channels, load)
  )
  return () => {
    runtime.setCatalogDesktopSink(null)
    setFullWindowBroadcaster(null)
    setFullWindowLiveChecker(null)
  }
}
