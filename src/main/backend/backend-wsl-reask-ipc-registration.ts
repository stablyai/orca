import {
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'
import { setShownVisibleWindowChecker } from '../host/full-window-broadcast-port'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { pruneUnwantedReasks } from '../ipc/preflight/wsl-renderer-reask-deferrals'
import {
  forwardWslDistroStarts,
  receiveWslDistroStart,
  recheckDeferredWslWork
} from '../wsl/discovery/wsl-distro-start-relay'
import { disposeWslDeferredRunningRecheck } from '../wsl/discovery/wsl-deferred-running-recheck'
import {
  createWslFocusRecheck,
  recheckStoppedWslDistros
} from '../wsl/host-lifecycle/wsl-stopped-distro-recheck'

export type InstallBackendWslReaskOptions = Pick<
  RegisterBackendIpcRowsOptions,
  'callHost' | 'hostSend'
> & {
  registrar: Pick<AgentHookIpcRegistrar, 'on' | 'removeListener'>
}

/** Wires backend-owned WSL re-ask visibility checks, focus recheck, and distro starts. */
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
  recheckDeferredWslWork()
  const stopStarts = forwardWslDistroStarts((distro, kind) => {
    void options.hostSend(null, BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, [distro, kind])
  })
  const onDistroLaunched = (_event: unknown, distro: unknown, kind: unknown): void => {
    if (!disposed) {
      receiveWslDistroStart(distro, kind)
    }
  }

  registrar.on(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, onWindowFocused)
  registrar.on(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, onDistroLaunched)

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    stopStarts()
    setShownVisibleWindowChecker(null)
    registrar.removeListener?.(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, onWindowFocused)
    registrar.removeListener?.(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, onDistroLaunched)
    disposeWslDeferredRunningRecheck()
  }
}
