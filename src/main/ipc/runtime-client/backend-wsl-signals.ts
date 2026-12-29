import {
  onWslMoveAutoMoveChanged,
  resolvedWslMoveAutoMove
} from '../../wsl/host-lifecycle/wsl-move-auto-move-policy'
import { releaseLostCoreMoves } from './backend-wsl-move-windows'
import {
  oncePerDistro,
  WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL
} from '#shared/remote-runtime/wsl-hosts/wsl-orcad-account-notice'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import { sendToAllFullWindows, sendToMainWindow } from '../../window/app-window-routing'
import { app } from 'electron'
import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'
import { runAfterFirstAppWindowPaint } from '../../startup/main-window/first-window-deferral'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '../../../shared/backend/backend-control-lane'
import { mainProcessState as state } from '../../startup/main-process-state'
import {
  onWslHostsNewWorkChanged,
  wslHostsAcceptNewWork
} from '../../wsl/host-lifecycle/wsl-host-gate'
import {
  forwardWslDistroStarts,
  receiveWslDistroStart,
  recheckDeferredWslWork
} from '../../wsl/discovery/wsl-distro-start-relay'
export function forwardFocusAndWslSignalsToBackend(
  backend: Pick<
    BackendSupervisor,
    'callRuntimeControl' | 'getConnectionState' | 'onConnectionStateChanged'
  >,
  isQuitting: () => boolean
): () => void {
  const notify = (
    channel:
      | 'wsl:desktopState'
      | typeof BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
      | typeof BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
    args: unknown[]
  ): void => {
    if (isQuitting()) {
      return
    }
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel,
        senderId: 0,
        args
      })
      .catch(() => {})
  }
  const onFocus = (): void => notify(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, [])
  app.on('browser-window-focus', onFocus)
  if (process.platform !== 'win32' && import.meta.env.MODE !== 'e2e') {
    return () => app.off('browser-window-focus', onFocus)
  }
  void state.initialProxyApplicationReady.then(async () => {
    const { startWslHostsPolicyLiveUpdates } =
      await import('../../wsl/host-lifecycle/wsl-hosts-policy-live-update')
    startWslHostsPolicyLiveUpdates()
  })
  const awake = state.agentAwakeService
  let auto = awake?.getStatus().mode === 'auto'
  let painted = false
  let disposed = false
  const sync = (): void => {
    if (!disposed && backend.getConnectionState().connected) {
      notify('wsl:desktopState', [
        painted,
        auto,
        wslHostsAcceptNewWork(),
        resolvedWslMoveAutoMove().liveCap
      ])
    }
  }
  const stopAwake = awake?.subscribe(({ mode }) => {
    if (auto !== (mode === 'auto')) {
      auto = mode === 'auto'
      sync()
    }
  })
  const stopMoves = onWslMoveAutoMoveChanged(sync)
  const stopPolicy = onWslHostsNewWorkChanged(sync)
  const stopConnection = backend.onConnectionStateChanged(({ connected }) => {
    if (connected && !isQuitting()) {
      recheckDeferredWslWork()
    }
    // A cancelled quit can defer recovery until the next connection.
    if (!isQuitting()) {
      releaseLostCoreMoves()
    }
    sync()
  })
  sync()
  runAfterFirstAppWindowPaint(() => {
    painted = true
    sync()
  }, 15_000)
  const stopLaunch = forwardWslDistroStarts((distro, kind) =>
    notify(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, [distro, kind])
  )
  return () => {
    app.off('browser-window-focus', onFocus)
    disposed = true
    stopMoves()
    stopPolicy()
    stopAwake?.()
    stopConnection()
    stopLaunch()
  }
}

const notifyAccountNotApplied = oncePerDistro((distro) =>
  sendToAllFullWindows(WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL, { distro })
)

export function routeWslHostSend(
  parsed: Extract<BackendRuntimeCoreIpcHostParams, { op: 'send' }>
): boolean {
  if (parsed.channel === BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL) {
    receiveWslDistroStart(parsed.args[0], parsed.args[1])
    return true
  }
  if (parsed.channel === 'wslMove:progress' || parsed.channel === 'wslMoveOrchestrator:status') {
    sendToMainWindow(parsed.channel, ...parsed.args)
    return true
  }
  if (parsed.channel === 'wslMove:stayedWorkspaces') {
    sendToAllFullWindows(parsed.channel, ...parsed.args)
    return true
  }
  if (parsed.channel === WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL) {
    const event = parsed.args[0]
    if (
      event &&
      typeof event === 'object' &&
      'distro' in event &&
      typeof event.distro === 'string'
    ) {
      notifyAccountNotApplied(event.distro)
    }
    return true
  }
  if (parsed.channel === 'wslHosts:awake') {
    const [id, statuses] = parsed.args
    if (typeof id === 'string' && Array.isArray(statuses)) {
      state.agentAwakeService?.setWslHostStatuses(id, statuses)
    }
    return true
  }
  return false
}
