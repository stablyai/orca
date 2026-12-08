import {
  BrowserWindow,
  ipcMain,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'
import {
  BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
  BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD,
  BACKEND_TERMINAL_INVOKE_CHANNELS,
  BACKEND_TERMINAL_NOTIFY_CHANNELS,
  type BackendTerminalInvokeChannel,
  type BackendTerminalNotifyChannel
} from '../../../shared/backend/backend-runtime-contract'
import { isResourceWindowVisible } from '../../window/visibility/resource-view-admission'
import { isMainWindowPtyIpcEvent } from '../pty/ipc/write-input'
import type { PtyRendererDelivery } from '../pty/session'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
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

/**
 * Forwards Row 5 terminal process identity, spawn/attach, inspection, and restoration IPC channels
 * from Electron main to the backend utility process behind `ORCA_DESKTOP_CORE_OWNER=backend`.
 * In-flight calls fail once when the backend dies and are never replayed.
 */
export function createBackendTerminalForwarder(
  backend: BackendRuntimeControlClient,
  options: BackendTerminalForwarderOptions
): BackendTerminalForwarder {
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
    if (channel === 'pty:listSessions') {
      const admission = args[1]
      if (
        typeof admission === 'object' &&
        admission !== null &&
        'resourceManagerView' in admission &&
        admission.resourceManagerView === true
      ) {
        const visible = isResourceWindowVisible(BrowserWindow.fromWebContents(event.sender))
        if (!visible) {
          throw new Error('view_not_visible')
        }
        resourceViewVisible = true
      }
    }

    let isMainWindow: boolean | undefined
    if (channel === 'pty:getTerminalAttention') {
      if (!isMainWindowPtyIpcEvent(event, options.getMainWindow())) {
        return {}
      }
      isMainWindow = true
    }

    const lifetime = abortWhenRendererGone(event.sender)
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
        lifetime.signal
      )
    } finally {
      lifetime.dispose()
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
      removeHandlers()
    }
  }
}
