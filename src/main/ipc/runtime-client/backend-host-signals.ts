import { app } from 'electron'
import {
  oncePerDistro,
  WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL
} from '#shared/remote-runtime/wsl-hosts/wsl-orcad-account-notice'
import type { BackendRuntimeCoreIpcHostParams } from '#shared/backend/backend-runtime-contract'
import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'
import { runAfterFirstAppWindowPaint } from '../../startup/main-window/first-window-deferral'
import { mainProcessState as state } from '../../startup/main-process-state'
import { sendToAllFullWindows } from '../../window/app-window-routing'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '../../../shared/backend/backend-control-lane'
import {
  onWslHostsNewWorkChanged,
  wslHostsAcceptNewWork
} from '../../wsl/host-lifecycle/wsl-host-gate'
import {
  forwardWslDistroStarts,
  receiveWslDistroStart,
  recheckDeferredWslWork
} from '../../wsl/discovery/wsl-distro-start-relay'

/** Forwards window focus and Windows-only WSL launch signals to the backend. */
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
      | 'terminalProcessAwake:desktopState'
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
  const awake = state.agentAwakeService
  let disposed = false
  let terminalAwakeEnabled = awake?.isTerminalProcessAwakeEnabled() === true
  const syncTerminalAwake = (): void => {
    if (!disposed && backend.getConnectionState().connected) {
      notify('terminalProcessAwake:desktopState', [terminalAwakeEnabled])
    }
  }
  const stopTerminalAwakePolicy = awake?.subscribeTerminalProcessAwakeEnabled((enabled) => {
    terminalAwakeEnabled = enabled
    syncTerminalAwake()
  })
  const stopTerminalAwakeConnection = backend.onConnectionStateChanged(({ connected }) => {
    if (connected) {
      syncTerminalAwake()
    }
  })
  syncTerminalAwake()
  const stopCommon = (): void => {
    disposed = true
    app.off('browser-window-focus', onFocus)
    stopTerminalAwakePolicy?.()
    stopTerminalAwakeConnection()
  }
  if (process.platform !== 'win32') {
    return stopCommon
  }
  let auto = awake?.getStatus().mode === 'auto'
  let painted = false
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
  const stopConnection = backend.onConnectionStateChanged(({ connected }) => {
    if (connected && !isQuitting()) {
      recheckDeferredWslWork()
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
    stopCommon()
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
