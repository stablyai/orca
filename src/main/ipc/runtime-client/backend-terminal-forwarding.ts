import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import {
  BACKEND_RUNTIME_TERMINAL_INVOKE_METHOD,
  BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD,
  BACKEND_TERMINAL_INVOKE_CHANNELS,
  BACKEND_TERMINAL_NOTIFY_CHANNELS,
  type BackendTerminalInvokeChannel,
  type BackendTerminalNotifyChannel
} from '#shared/backend/backend-runtime-contract'
import {
  validateTerminalViewAttributes,
  type TerminalViewAttributes
} from '#shared/terminal/protocol/queries/terminal-view-attributes'
import { isFullTrustWindowSender } from '../../window/app-window-registry'
import {
  isFullTrustRendererSender,
  isRegisteredAppWindowSender
} from '../renderer-requests/main-renderer-sender-trust'
import { admitResourceView } from './backend-resource-view'
import type { PtyRendererDelivery } from '../../runtime/terminal/pty/pty-host-bindings'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { coreIpcError } from '#shared/backend/backend-document-ipc'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'
import { isPersonsAct } from './backend-repeatable-reads'

type BackendTerminalForwarder = {
  register(): void
  readTerminalViewAttributes(): TerminalViewAttributes | undefined
  onConnectionChanged(connected: boolean): void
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

/** Only a person closing a terminal marks its check; the timed checks on this channel never wait. */
const isCloseCheck = (channel: BackendTerminalInvokeChannel, arg: unknown): boolean =>
  channel === 'pty:inspectProcess' &&
  typeof arg === 'object' &&
  arg !== null &&
  'closing' in arg &&
  arg.closing === true

/**
 * Forwards terminal process identity, spawn/attach, inspection, and restoration IPC channels
 * from Electron main to the backend utility process behind `ORCA_DESKTOP_CORE_OWNER=backend`.
 * A call already sent when the backend dies fails once and is never replayed; an unsent one waits.
 */
export function createBackendTerminalForwarder(
  backend: BackendRuntimeControlClient,
  options: BackendTerminalForwarderOptions
): BackendTerminalForwarder {
  const activeControllers = new Set<AbortController>()
  let connected = false
  let viewAttributes: TerminalViewAttributes | undefined
  let pendingViewAttributes = false

  const forwardInvoke = async (
    channel: BackendTerminalInvokeChannel,
    event: IpcMainInvokeEvent,
    args: unknown[]
  ): Promise<unknown> => {
    if (event.sender.isDestroyed() || !isCurrentMainFrame(event)) {
      throw new Error(`Terminal IPC call (${channel}) must originate from the current main frame`)
    }
    if (
      channel === 'pty:spawn'
        ? !isFullTrustRendererSender(event.sender)
        : !isRegisteredAppWindowSender(event.sender)
    ) {
      throw new Error(`Terminal IPC call (${channel}) requires a trusted Orca window`)
    }
    options.trackSender(event.sender)

    const watchedResourceWindow =
      channel === 'pty:listSessions' ? admitResourceView(event.sender, args[1]) : null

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
          ...(watchedResourceWindow ? { resourceViewVisible: true } : {}),
          ...(isMainWindow !== undefined ? { isMainWindow } : {})
        },
        controller.signal,
        { holdUntilBack: isPersonsAct(channel) || isCloseCheck(channel, args[0]) }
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
      throw coreIpcError(error)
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

  const notify = (
    channel: BackendTerminalNotifyChannel,
    args: unknown[],
    senderId: number
  ): void => {
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_TERMINAL_NOTIFY_METHOD, { channel, args, senderId })
      .catch(() => {})
  }

  const forwardNotify = (
    channel: BackendTerminalNotifyChannel,
    event: IpcMainEvent,
    args: unknown[]
  ): void => {
    if (
      event.sender.isDestroyed() ||
      !isCurrentMainFrame(event) ||
      !isRegisteredAppWindowSender(event.sender)
    ) {
      return
    }
    options.trackSender(event.sender)
    if (channel === 'pty:terminalViewAttributes') {
      const attributes = validateTerminalViewAttributes(args[0])
      if (!attributes) {
        return
      }
      viewAttributes = attributes
      if (!connected) {
        pendingViewAttributes = true
        return
      }
    }
    notify(channel, args, event.sender.id)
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

    readTerminalViewAttributes() {
      pendingViewAttributes = false
      return viewAttributes
    },

    onConnectionChanged(next): void {
      connected = next
      // Only a change since bootstrap needs a separate notification.
      if (connected && pendingViewAttributes && viewAttributes) {
        pendingViewAttributes = false
        notify('pty:terminalViewAttributes', [viewAttributes], 0)
      }
    },

    dispose(): void {
      viewAttributes = undefined
      for (const controller of activeControllers) {
        controller.abort()
      }
      activeControllers.clear()
      removeHandlers()
    }
  }
}
