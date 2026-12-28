import {
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import {
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
  BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD,
  BACKEND_TERMINAL_INVOKE_CHANNELS,
  BACKEND_TERMINAL_NOTIFY_CHANNELS,
  type BackendTerminalInvokeChannel,
  type BackendTerminalNotifyChannel
} from '#shared/backend/backend-runtime-contract'
import { isFullTrustWindowSender } from '../../window/app-window-registry'
import { isResourceWindowVisible } from '../../window/visibility/resource-view-admission'
import type { PtyRendererDelivery } from '../../runtime/terminal/pty/pty-host-bindings'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { isBackendUnavailable } from '../../backend-desktop/backend-supervisor-state'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendTerminalForwarder = {
  register(): void
  dispose(): void
}

type BackendTerminalForwarderOptions = {
  getMainWindow: () => PtyRendererDelivery | undefined
  trackSender: (sender: WebContents) => void
}

function isCurrentMainFrame(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  return event.senderFrame === event.sender.mainFrame
}

function isTrustedTerminalAttentionSender(
  event: IpcMainInvokeEvent,
  mainWindow: PtyRendererDelivery | undefined
): boolean {
  if (isFullTrustWindowSender(event.sender)) {
    return true
  }
  return Boolean(
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed() &&
    event.sender === mainWindow.webContents
  )
}

/**
 * Forwards Row 5 terminal process identity, spawn/attach, inspection, and restoration IPC channels
 * from Electron main to the backend utility process behind `ORCA_DESKTOP_CORE_OWNER=backend`.
 * In-flight calls fail once when the backend dies and are never replayed.
 */
export function createBackendTerminalForwarder(
  backend: BackendRuntimeControlClient,
  options: BackendTerminalForwarderOptions
): BackendTerminalForwarder {
  const activeControllers = new Set<AbortController>()

  const forwardInvoke = async (
    channel: BackendTerminalInvokeChannel,
    event: IpcMainInvokeEvent,
    args: unknown[]
  ): Promise<unknown> => {
    if (event.sender.isDestroyed() || !isCurrentMainFrame(event)) {
      throw new Error(`Terminal IPC call (${channel}) must originate from the current main frame`)
    }
    options.trackSender(event.sender)

    let resourceViewVisible: boolean | undefined
    let watchedResourceWindow: BrowserWindow | null = null
    if (channel === 'pty:listSessions') {
      const admission = args[1]
      if (
        typeof admission === 'object' &&
        admission !== null &&
        'resourceManagerView' in admission &&
        admission.resourceManagerView === true
      ) {
        const window = BrowserWindow.fromWebContents(event.sender)
        if (!isResourceWindowVisible(window)) {
          throw new Error('view_not_visible')
        }
        resourceViewVisible = true
        watchedResourceWindow = window
      }
    }

    let isMainWindow: boolean | undefined
    if (channel === 'pty:getTerminalAttention') {
      if (!isTrustedTerminalAttentionSender(event, options.getMainWindow())) {
        return {}
      }
      isMainWindow = true
    }

    const controller = new AbortController()
    activeControllers.add(controller)
    const lifetime = abortWhenRendererGone(event.sender)
    const abortCall = (): void => controller.abort()
    lifetime.signal.addEventListener('abort', abortCall, { once: true })

    // Revoke resource-view admission immediately if the window hides, minimizes, or closes mid-listing.
    const onWindowHidden = watchedResourceWindow
      ? () => controller.abort(new Error('view_not_visible'))
      : undefined
    if (watchedResourceWindow && onWindowHidden) {
      watchedResourceWindow.once?.('hide', onWindowHidden)
      watchedResourceWindow.once?.('minimize', onWindowHidden)
      watchedResourceWindow.once?.('closed', onWindowHidden)
    }

    try {
      return await backend.callRuntimeControl(
        BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
        {
          channel,
          args,
          senderId: event.sender.id,
          ...(resourceViewVisible !== undefined ? { resourceViewVisible } : {}),
          ...(isMainWindow !== undefined ? { isMainWindow } : {})
        },
        controller.signal
      )
    } catch (error) {
      if (
        watchedResourceWindow &&
        controller.signal.aborted &&
        controller.signal.reason instanceof Error &&
        controller.signal.reason.message === 'view_not_visible'
      ) {
        throw controller.signal.reason
      }
      if (isBackendUnavailable(error)) {
        throw Object.assign(new Error(`${BACKEND_RUNTIME_UNAVAILABLE_CODE}: ${error.message}`), {
          code: BACKEND_RUNTIME_UNAVAILABLE_CODE
        })
      }
      throw error
    } finally {
      activeControllers.delete(controller)
      lifetime.signal.removeEventListener('abort', abortCall)
      lifetime.dispose()
      if (watchedResourceWindow && onWindowHidden) {
        watchedResourceWindow.off?.('hide', onWindowHidden)
        watchedResourceWindow.off?.('minimize', onWindowHidden)
        watchedResourceWindow.off?.('closed', onWindowHidden)
      }
    }
  }

  const forwardNotify = (
    channel: BackendTerminalNotifyChannel,
    event: IpcMainEvent,
    args: unknown[]
  ): void => {
    if (event.sender.isDestroyed() || !isCurrentMainFrame(event)) {
      return
    }
    options.trackSender(event.sender)
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD, {
        channel,
        args,
        senderId: event.sender.id
      })
      .catch(() => {})
  }

  const removeHandlers = (): void => {
    for (const channel of BACKEND_TERMINAL_INVOKE_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
    for (const channel of BACKEND_TERMINAL_NOTIFY_CHANNELS) {
      ipcMain.removeAllListeners(channel)
    }
  }

  return {
    register(): void {
      removeHandlers()
      for (const channel of BACKEND_TERMINAL_INVOKE_CHANNELS) {
        ipcMain.handle(channel, (event, ...args: unknown[]) => forwardInvoke(channel, event, args))
      }
      for (const channel of BACKEND_TERMINAL_NOTIFY_CHANNELS) {
        ipcMain.on(channel, (event, ...args: unknown[]) => forwardNotify(channel, event, args))
      }
    },

    dispose(): void {
      for (const controller of activeControllers) {
        controller.abort()
      }
      activeControllers.clear()
      removeHandlers()
    }
  }
}
