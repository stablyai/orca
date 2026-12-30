import {
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { setShownVisibleWindowChecker } from '../host/full-window-broadcast-port'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { pruneUnwantedReasks } from '../ipc/preflight/wsl-renderer-reask-deferrals'
import {
  noteWslDistroLaunched,
  onWslDistroGateNote
} from '../wsl/discovery/wsl-background-distro-gate'
import { disposeWslDeferredRunningRecheck } from '../wsl/discovery/wsl-deferred-running-recheck'
import {
  createWslFocusRecheck,
  recheckStoppedWslDistros
} from '../wsl/host-lifecycle/wsl-stopped-distro-recheck'

export type InstallBackendWslReaskOptions = {
  registrar: Pick<AgentHookIpcRegistrar, 'on' | 'removeListener'>
  callHost: (params: BackendRuntimeCoreIpcHostParams) => Promise<unknown>
  notifyHost?: (params: BackendRuntimeCoreIpcHostParams) => Promise<void>
}

/** Wires backend-owned WSL re-ask visibility checks, focus recheck, and main/backend stop/launch forwarding. */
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
    if (!disposed) {
      void focusRecheck().catch(() => {})
    }
  }
  const onDistroLaunched = (_event: unknown, distro: unknown): void => {
    if (!disposed && typeof distro === 'string' && distro.trim()) {
      noteWslDistroLaunched(distro)
    }
  }
  // Forward backend-observed stops one-way to Electron main (main only forwards launches back).
  const stopGateNotes = onWslDistroGateNote((note) => {
    if (disposed || note.kind !== 'stopped' || !note.distro.trim()) {
      return
    }
    let observedMonotonicMs: number | undefined
    if (note.observedAt !== undefined && Number.isFinite(note.observedAt)) {
      const monotonicNowMs = Number(process.hrtime.bigint()) / 1_000_000
      const ageMs = Math.max(0, performance.now() - note.observedAt)
      observedMonotonicMs = Math.max(0, monotonicNowMs - ageMs)
    }
    const params: BackendRuntimeCoreIpcHostParams = {
      op: 'wslDistroMayHaveStopped',
      distro: note.distro,
      ...(note.shellExit ? { shellExit: true } : {}),
      ...(note.seen ? { seen: true } : {}),
      ...(note.disappeared ? { disappeared: true } : {}),
      ...(observedMonotonicMs !== undefined ? { observedMonotonicMs } : {})
    }
    const send = notifyHost ?? callHost
    try {
      void Promise.resolve(send(params)).catch(() => {})
    } catch {
      // Ignore synchronous host-notification failures during shutdown or transport teardown.
    }
  })

  registrar.on(BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL, onWindowFocused)
  registrar.on(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, onDistroLaunched)

  return () => {
    if (disposed) {
      return
    }
    disposed = true
    setShownVisibleWindowChecker(null)
    stopGateNotes()
    registrar.removeListener?.(BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL, onWindowFocused)
    registrar.removeListener?.(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, onDistroLaunched)
    disposeWslDeferredRunningRecheck()
  }
}
