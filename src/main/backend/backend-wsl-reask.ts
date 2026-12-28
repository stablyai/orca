import {
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { setShownVisibleWindowChecker } from '../host/full-window-broadcast-port'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { pruneUnwantedReasks } from '../ipc/preflight/wsl-renderer-reask-deferrals'
import { noteWslDistroLaunched } from '../wsl/discovery/wsl-background-distro-gate'
import { disposeWslDeferredRunningRecheck } from '../wsl/discovery/wsl-deferred-running-recheck'
import {
  createWslFocusRecheck,
  recheckStoppedWslDistros
} from '../wsl/host-lifecycle/wsl-stopped-distro-recheck'

export type InstallBackendWslReaskOptions = {
  registrar: Pick<AgentHookIpcRegistrar, 'on' | 'removeListener'>
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
}

/** Wires backend-owned WSL re-ask visibility checks, focus recheck, and main-side launch forwarding. */
export function installBackendWslReask(options: InstallBackendWslReaskOptions): () => void {
  const { registrar, callHost } = options
  let disposed = false

  setShownVisibleWindowChecker(() =>
    disposed
      ? false
      : callHost({ op: 'shownVisibleWindow' }).then(
          (visible) => visible === true,
          () => false
        )
  )

  const focusRecheck = createWslFocusRecheck(recheckStoppedWslDistros, {
    pruneReadWaits: pruneUnwantedReasks
  })
  const onWindowFocused = (): void => {
    if (!disposed && process.platform === 'win32') {
      void focusRecheck().catch(() => {})
    }
  }
  const onDistroLaunched = (_event: unknown, distro: unknown): void => {
    if (!disposed && typeof distro === 'string' && distro.trim()) {
      noteWslDistroLaunched(distro)
    }
  }

  registrar.on(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, onWindowFocused)
  registrar.on(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, onDistroLaunched)

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    setShownVisibleWindowChecker(null)
    registrar.removeListener?.(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, onWindowFocused)
    registrar.removeListener?.(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, onDistroLaunched)
    disposeWslDeferredRunningRecheck()
  }
}
