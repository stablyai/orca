import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import {
  BACKEND_CORE_IPC_INVOKE_CHANNELS,
  BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
  BACKEND_RUNTIME_UNAVAILABLE_CODE,
  type BackendCoreIpcInvokeChannel
} from '../../../shared/backend/backend-runtime-contract'
import { backendRoleMessages } from '../../backend-desktop/backend-supervisor-state'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type BackendCoreIpcForwarder = {
  register(): void
  dispose(): void
}

type BackendCoreIpcForwarderOptions = {
  trackSender: (sender: WebContents) => void
}

const PORT_DISCONNECTED_MESSAGE = 'Orca disconnected. Try again after it reconnects.'

function isCurrentMainFrame(event: IpcMainInvokeEvent): boolean {
  return event.senderFrame === event.sender.mainFrame
}

function createBackendUnavailableError(message: string): Error & { code: string } {
  return Object.assign(new Error(`${BACKEND_RUNTIME_UNAVAILABLE_CODE}: ${message}`), {
    code: BACKEND_RUNTIME_UNAVAILABLE_CODE
  })
}

/**
 * Forwards Row 7a IPC channels (stats, automations, worktree hooks, AI Vault) from Electron main
 * to the backend utility process behind `ORCA_DESKTOP_CORE_OWNER=backend`.
 * In-flight calls fail once with `backend_unavailable` when the backend dies and are never replayed.
 */
export function createBackendCoreIpcForwarder(
  backend: BackendRuntimeControlClient,
  options: BackendCoreIpcForwarderOptions
): BackendCoreIpcForwarder {
  const disconnectedMessage = backendRoleMessages('runtime').disconnected
  const activeControllers = new Set<AbortController>()

  const forwardInvoke = async (
    channel: BackendCoreIpcInvokeChannel,
    event: IpcMainInvokeEvent,
    args: unknown[]
  ): Promise<unknown> => {
    if (event.sender.isDestroyed() || !isCurrentMainFrame(event)) {
      throw new Error(`Core IPC call (${channel}) must originate from the current main frame`)
    }
    options.trackSender(event.sender)

    const controller = new AbortController()
    activeControllers.add(controller)
    const lifetime = abortWhenRendererGone(event.sender)
    const abortCall = (): void => controller.abort()
    lifetime.signal.addEventListener('abort', abortCall, { once: true })

    try {
      return await backend.callRuntimeControl(
        BACKEND_RUNTIME_CORE_IPC_INVOKE_METHOD,
        {
          channel,
          args,
          senderId: event.sender.id
        },
        controller.signal
      )
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === disconnectedMessage || error.message === PORT_DISCONNECTED_MESSAGE)
      ) {
        throw createBackendUnavailableError(disconnectedMessage)
      }
      throw error
    } finally {
      activeControllers.delete(controller)
      lifetime.signal.removeEventListener('abort', abortCall)
      lifetime.dispose()
    }
  }

  const removeHandlers = (): void => {
    for (const channel of BACKEND_CORE_IPC_INVOKE_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }

  return {
    register(): void {
      removeHandlers()
      for (const channel of BACKEND_CORE_IPC_INVOKE_CHANNELS) {
        ipcMain.handle(channel, (event, ...args: unknown[]) => forwardInvoke(channel, event, args))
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
