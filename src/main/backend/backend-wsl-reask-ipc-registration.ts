import {
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import type { RegisterBackendIpcRowsOptions } from './backend-ipc-rows'
import { setShownVisibleWindowChecker } from '../host/full-window-broadcast-port'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { pruneUnwantedReasks } from '../ipc/preflight/wsl-renderer-reask-deferrals'
import { onWslDistroGateNote } from '../wsl/discovery/wsl-background-distro-gate'
import {
  forwardWslDistroStarts,
  receiveWslDistroStart,
  recheckDeferredWslWork
} from '../wsl/discovery/wsl-distro-start-relay'
import { disposeWslDeferredRunningRecheck } from '../wsl/discovery/wsl-deferred-running-recheck'
import {
  createWslFocusRecheck,
  recheckStoppedWslDistros
} from '../wsl/host-lifecycle/connecting/wsl-stopped-distro-recheck'

export type InstallBackendWslReaskOptions = Pick<RegisterBackendIpcRowsOptions, 'callHost'> &
  Partial<Pick<RegisterBackendIpcRowsOptions, 'hostSend'>> & {
    registrar: Pick<AgentHookIpcRegistrar, 'on' | 'removeListener'>
    notifyHost?: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
  }

/** Wires backend-owned WSL re-ask visibility checks, focus recheck, and distro starts/stops. */
export function installBackendWslReask(options: InstallBackendWslReaskOptions): () => void {
  const { registrar, callHost, notifyHost } = options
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
    void options.hostSend?.(null, BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, [distro, kind])
  })
  const onDistroLaunched = (_event: unknown, distro: unknown, kind: unknown): void => {
    if (!disposed) {
      receiveWslDistroStart(distro, kind)
    }
  }
  // Forward backend-observed stops one-way to Electron main (main only forwards launches back).
  const stopGateNotes = onWslDistroGateNote((note) => {
    if (disposed || note.kind !== 'stopped' || !note.distro.trim()) {
      return
    }
    const hrNowMs = Number(process.hrtime.bigint()) / 1_000_000
    const observedMonotonicMs =
      typeof note.observedAt === 'number' && Number.isFinite(note.observedAt)
        ? Math.max(0, hrNowMs - Math.max(0, performance.now() - note.observedAt))
        : Math.max(0, hrNowMs)
    const params: BackendRuntimeCoreIpcHostParams = {
      op: 'wslDistroMayHaveStopped',
      distro: note.distro,
      ...(note.shellExit ? { shellExit: true } : {}),
      ...(note.seen ? { seen: true } : {}),
      ...(note.disappeared ? { disappeared: true } : {}),
      observedMonotonicMs
    }
    const send = notifyHost ?? callHost
    try {
      void Promise.resolve(send(params)).catch(() => {})
    } catch {
      // Ignore synchronous host-notification failures during shutdown or transport teardown.
    }
  })

  registrar.on(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, onWindowFocused)
  registrar.on(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, onDistroLaunched)

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    stopStarts()
    setShownVisibleWindowChecker(null)
    stopGateNotes()
    registrar.removeListener?.(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, onWindowFocused)
    registrar.removeListener?.(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, onDistroLaunched)
    disposeWslDeferredRunningRecheck()
  }
}
