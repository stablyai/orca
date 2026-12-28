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
import { onWslDistroLaunchSignal } from '../../wsl/discovery/wsl-distro-launch-signal'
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
  if (process.platform !== 'win32') {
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
      notify('wsl:desktopState', [painted, auto, wslHostsAcceptNewWork()])
    }
  }
  const stopAwake = awake?.subscribe(({ mode }) => {
    if (auto !== (mode === 'auto')) {
      auto = mode === 'auto'
      sync()
    }
  })
  const stopPolicy = onWslHostsNewWorkChanged(sync)
  const stopConnection = backend.onConnectionStateChanged(sync)
  sync()
  runAfterFirstAppWindowPaint(() => {
    painted = true
    sync()
  }, 15_000)
  const stopLaunch = onWslDistroLaunchSignal((distro) =>
    notify(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, [distro])
  )
  return () => {
    app.off('browser-window-focus', onFocus)
    disposed = true
    stopPolicy()
    stopAwake?.()
    stopConnection()
    stopLaunch()
  }
}
