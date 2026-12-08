import { app, type BrowserWindow, type WebContents } from 'electron'
import type { BackendChannelLimits } from '../../shared/backend/backend-port-rpc'
import {
  BACKEND_CONNECTION_CHANGED,
  type BackendConnectionState,
  type BackendSupervisorRole
} from '../../shared/backend/backend-service-contract'
import { backendDocumentRole } from './backend-desktop-capabilities'

export function backendDisconnectedMessage(role: BackendSupervisorRole): string {
  return role === 'runtime'
    ? 'Orca backend disconnected. Try again after it reconnects.'
    : 'Usage disconnected. Try again after it reconnects.'
}

export function backendStartFailedMessage(role: BackendSupervisorRole): string {
  return role === 'runtime'
    ? 'Orca backend could not start. Try restarting it.'
    : 'Usage could not start. Try refreshing the usage view.'
}

export function backendUnavailableTimeoutMessage(role: BackendSupervisorRole): string {
  return role === 'runtime'
    ? 'Orca backend is still unavailable. Try restarting it.'
    : 'Usage is still unavailable. Try refreshing the usage view.'
}

/** Tracks supervisor connection state, notifies main listeners, and syncs newly opened windows in runtime role. */
export class BackendConnectionStateTracker {
  private state: BackendConnectionState
  private readonly listeners = new Set<(state: BackendConnectionState) => void>()
  private readonly windowCleanups = new Set<() => void>()

  private readonly attachWindow = (contents: WebContents | undefined): void => {
    if (!contents || contents.isDestroyed()) {
      return
    }
    const syncState = (): void => {
      if (
        !this.isDesiredRunning() ||
        contents.isDestroyed() ||
        backendDocumentRole(contents) === null ||
        (!this.state.connected && !this.state.unavailable)
      ) {
        return
      }
      try {
        contents.mainFrame?.postMessage(BACKEND_CONNECTION_CHANGED, {
          connected: this.state.connected,
          unavailable: this.state.unavailable
        })
      } catch {
        // Ignore windows whose main frame was disposed before receiving initial status.
      }
    }
    const cleanup = (): void => {
      this.windowCleanups.delete(cleanup)
      contents.off('did-finish-load', syncState)
      contents.off('destroyed', cleanup)
    }
    this.windowCleanups.add(cleanup)
    contents.on('did-finish-load', syncState)
    contents.once('destroyed', cleanup)
  }

  private readonly onBrowserWindowCreated = (_event: unknown, window: BrowserWindow): void => {
    this.attachWindow(window?.webContents)
  }

  constructor(
    private readonly role: BackendSupervisorRole,
    private readonly isDesiredRunning: () => boolean,
    private readonly broadcastToDocuments: (connected: boolean, unavailable: boolean) => void,
    listExistingWindows?: TrustedWindowProvider
  ) {
    this.state = {
      connected: false,
      unavailable: false,
      phase: role === 'runtime' ? 'starting' : 'stopped',
      incarnation: null
    }
    if (role === 'runtime') {
      app.on('browser-window-created', this.onBrowserWindowCreated)
      for (const contents of listExistingWindows?.() ?? []) {
        if (typeof contents.on === 'function' && typeof contents.once === 'function') {
          this.attachWindow(contents)
        }
      }
    }
  }

  get current(): BackendConnectionState {
    return { ...this.state }
  }

  onChange(listener: (state: BackendConnectionState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  update(next: BackendConnectionState, broadcast: boolean): void {
    const prev = this.state
    const changed =
      prev.connected !== next.connected ||
      prev.unavailable !== next.unavailable ||
      prev.phase !== next.phase ||
      prev.incarnation !== next.incarnation
    this.state = next
    if (changed) {
      for (const listener of Array.from(this.listeners)) {
        listener({ ...next })
      }
    }
    if (broadcast) {
      this.broadcastToDocuments(next.connected, next.unavailable)
    }
  }

  dispose(): void {
    if (this.role === 'runtime') {
      app.off('browser-window-created', this.onBrowserWindowCreated)
    }
    for (const cleanup of Array.from(this.windowCleanups)) {
      cleanup()
    }
    this.windowCleanups.clear()
    this.update(
      { connected: false, unavailable: false, phase: 'stopped', incarnation: null },
      false
    )
  }
}

export function createProgressTimer(
  timeoutMs: number,
  onTimeout: () => void
): {
  arm(): void
  clear(): void
} {
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
  return {
    arm(): void {
      clear()
      timer = setTimeout(() => {
        timer = undefined
        onTimeout()
      }, timeoutMs)
    },
    clear
  }
}

export function createUnrefOneShotTimer(
  delayMs: number,
  onFire: () => void
): {
  arm(): void
  clear(): void
} {
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    arm(): void {
      if (timer !== undefined) {
        return
      }
      timer = setTimeout(() => {
        timer = undefined
        onFire()
      }, delayMs)
      timer.unref?.()
    },
    clear(): void {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
    }
  }
}

export function computeDisconnectedConnectionState(args: {
  desiredRunning: boolean
  unavailable: boolean
  willRestart: boolean
}): BackendConnectionState {
  return {
    connected: false,
    unavailable: args.unavailable,
    phase: !args.desiredRunning
      ? 'stopped'
      : args.unavailable
        ? 'unavailable'
        : args.willRestart
          ? 'reconnecting'
          : 'stopped',
    incarnation: null
  }
}

export type TrustedWindowProvider = () => WebContents[]

export type BackendSupervisorOptions = {
  role?: BackendSupervisorRole
  rpcLimits?: BackendChannelLimits
  stallTimeoutMs?: number
  probeTimeoutMs?: number
  startupProgressTimeoutMs?: number
  killExitGraceMs?: number
  killConfirmMs?: number
  restartBaseDelayMs?: number
  maxRestartsInWindow?: number
  listTrustedWindows?: TrustedWindowProvider
  isProcessAlive?: (pid: number) => boolean
  forceKillPid?: (pid: number) => void
}

export function resolveSupervisorTimings(
  options: BackendSupervisorOptions | undefined,
  defaultStartupTimeoutMs: number,
  defaultKillExitGraceMs: number
) {
  return {
    restartBaseDelayMs: options?.restartBaseDelayMs ?? 250,
    maxRestartsInWindow: options?.maxRestartsInWindow ?? 3,
    startupTimeoutMs: options?.startupProgressTimeoutMs ?? defaultStartupTimeoutMs,
    killExitGraceMs: options?.killExitGraceMs ?? defaultKillExitGraceMs
  }
}
