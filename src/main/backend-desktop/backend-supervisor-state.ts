import { backendRoleMessages } from '#shared/backend/backend-service-constants'
import type { BackendWindowRestore } from '#shared/backend/backend-window-host-contract'
import { app, type BrowserWindow, type WebContents } from 'electron'
import type { BackendChannelLimits } from '#shared/backend/backend-port-rpc'
import {
  BACKEND_CONNECTION_CHANGED,
  type BackendBootstrap,
  type BackendConnectionState,
  type BackendSupervisorRole
} from '#shared/backend/backend-service-contract'
import { backendDocumentRole } from './backend-desktop-capabilities'

export type BackendSupervisorOptions = {
  readPluginShortcuts?: () => BackendBootstrap['pluginShortcuts']
  readTerminalViewAttributes?: () => BackendBootstrap['terminalViewAttributes']
  readWindowRestore?: () => BackendWindowRestore | undefined
  role?: BackendSupervisorRole
  deferRestart?: () => boolean
  rpcLimits?: BackendChannelLimits
  stallTimeoutMs?: number
  probeTimeoutMs?: number
  startupProgressTimeoutMs?: number
  killExitGraceMs?: number
  killConfirmMs?: number
  restartBaseDelayMs?: number
  maxRestartsInWindow?: number
  listTrustedWindows?: () => WebContents[]
  isProcessAlive?: (pid: number) => boolean
  forceKillPid?: (pid: number) => void
  onRuntimeControl?: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>
}

export { backendRoleMessages }

export function isBackendUnavailable(error: unknown): error is Error {
  if (!(error instanceof Error)) {
    return false
  }
  const { disconnected, startFailed, unavailableTimeout } = backendRoleMessages('runtime')
  return [
    disconnected,
    startFailed,
    unavailableTimeout,
    'Orca disconnected. Try again after it reconnects.'
  ].includes(error.message)
}

/** A click may start a stopped WSL distro; its repeat may come after the person has left. */
export function withoutWslWake(params: unknown): unknown {
  if (!params || typeof params !== 'object' || !('args' in params) || !Array.isArray(params.args)) {
    return params
  }
  const args = params.args.map((arg: unknown) =>
    arg &&
    typeof arg === 'object' &&
    !Array.isArray(arg) &&
    ('wakeWslDistro' in arg || 'repoPath' in arg)
      ? { ...arg, wakeWslDistro: false }
      : arg
  )
  return { ...params, args }
}

export function createResettableTimer(delayMs: number, onTimeout: () => void, unref = false) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = (): void => (clearTimeout(timer), (timer = undefined))
  return {
    arm(ms = delayMs): void {
      clear()
      timer = setTimeout(() => ((timer = undefined), onTimeout()), ms)
      if (unref) {
        timer.unref?.()
      }
    },
    clear
  }
}

export function createChildExitWatcher(args: {
  getPid: () => number | undefined
  isCurrent: () => boolean
  isAlive: (pid: number) => boolean
  forceKill: (pid: number) => void
  killChild: () => void
  killExitGraceMs: number
  killConfirmMs: number
  onConfirmedDead: () => void
}) {
  let attempts = 0
  let stopped = false
  const killAndCheck = (pid: number): boolean => (
    args.forceKill(pid),
    args.killChild(),
    !args.isAlive(pid)
  )
  const verify = (): void => {
    const pid = args.getPid()
    if (stopped) {
      return
    }
    if (pid === undefined || !args.isAlive(pid) || (attempts === 0 && killAndCheck(pid))) {
      args.onConfirmedDead()
      return
    }
    attempts += 1
    if (args.isCurrent()) {
      confirmTimer.arm(attempts < 20 ? args.killConfirmMs : Math.min(args.killConfirmMs * 4, 5_000))
    }
  }
  const confirmTimer = createResettableTimer(args.killConfirmMs, verify, true)
  const fallbackTimer = createResettableTimer(args.killExitGraceMs, verify, true)
  return {
    armFallback: () => fallbackTimer.arm(),
    ensureDeadForRetry(): boolean {
      const pid = args.getPid()
      if (pid === undefined || !args.isAlive(pid) || killAndCheck(pid)) {
        return true
      }
      confirmTimer.arm()
      return false
    },
    clear: (): void => ((stopped = true), fallbackTimer.clear(), confirmTimer.clear())
  }
}

export function createConnectionStateTracker(
  role: BackendSupervisorRole,
  isDesiredRunning: () => boolean,
  broadcast: (connected: boolean, unavailable: boolean) => void,
  listExisting?: () => WebContents[]
) {
  let state: BackendConnectionState = {
    connected: false,
    unavailable: false,
    phase: role === 'runtime' ? 'starting' : 'stopped',
    incarnation: null
  }
  const listeners = new Set<(state: BackendConnectionState) => void>()
  const windowCleanups = new Set<() => void>()
  const attachWindow = (contents: WebContents | undefined): void => {
    if (!contents || contents.isDestroyed()) {
      return
    }
    const syncState = (): void => {
      const { connected, unavailable } = state
      if (
        isDesiredRunning() &&
        !contents.isDestroyed() &&
        backendDocumentRole(contents) !== null &&
        (connected || unavailable)
      ) {
        try {
          contents.mainFrame?.postMessage(BACKEND_CONNECTION_CHANGED, { connected, unavailable })
        } catch {}
      }
    }
    const cleanup = (): void => {
      windowCleanups.delete(cleanup)
      contents.off('did-finish-load', syncState).off('destroyed', cleanup)
    }
    windowCleanups.add(cleanup)
    contents.on('did-finish-load', syncState).once('destroyed', cleanup)
  }
  const onWindowCreated = (_event: unknown, win: BrowserWindow): void =>
    attachWindow(win?.webContents)
  if (role === 'runtime') {
    app.on('browser-window-created', onWindowCreated)
    listExisting?.().forEach(
      (c) => typeof c.on === 'function' && typeof c.once === 'function' && attachWindow(c)
    )
  }
  const update = (next: BackendConnectionState, notifyDocs: boolean): void => {
    const prev = state
    state = next
    if (
      prev.connected !== next.connected ||
      prev.unavailable !== next.unavailable ||
      prev.phase !== next.phase ||
      prev.incarnation !== next.incarnation
    ) {
      Array.from(listeners).forEach((fn) => {
        try {
          fn({ ...next })
        } catch {}
      })
    }
    if (notifyDocs) {
      broadcast(next.connected, next.unavailable)
    }
  }
  return {
    get current() {
      return { ...state }
    },
    onChange(listener: (state: BackendConnectionState) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    update,
    dispose(): void {
      if (role === 'runtime') {
        app.off('browser-window-created', onWindowCreated)
      }
      Array.from(windowCleanups).forEach((fn) => fn())
      windowCleanups.clear()
      update({ connected: false, unavailable: false, phase: 'stopped', incarnation: null }, false)
    }
  }
}
