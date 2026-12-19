import { BrowserWindow } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { PluginService } from '../../plugins/plugin-service'
import {
  factoryWorkerChatSessions,
  onFactoryWorkerPaneOpened
} from '../../factory-workers/factory-worker-chat-runtime'
import {
  FACTORY_WORKER_CHAT_CAPABILITY,
  FACTORY_WORKER_CHAT_CHANNELS,
  type FactoryWorkerSendResult
} from '../../../shared/factory-workers/factory-worker-chat'

export function registerFactoryWorkerChatHandlers(
  pluginService: PluginService,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle(FACTORY_WORKER_CHAT_CHANNELS.list, () => factoryWorkerChatSessions.list())
  ipc.handle(
    FACTORY_WORKER_CHAT_CHANNELS.send,
    async (_event, args: unknown): Promise<FactoryWorkerSendResult> => {
      if (
        typeof args !== 'object' ||
        args === null ||
        !('ptyId' in args && 'text' in args) ||
        typeof args.ptyId !== 'string' ||
        typeof args.text !== 'string'
      ) {
        return { ok: false, reason: 'Invalid message.' }
      }
      const { ptyId, text } = args
      await pluginService.whenReady()
      // Why: read the grant on every send so revoking it takes effect at once.
      const pluginKey = factoryWorkerChatSessions.pluginKeyFor(ptyId)
      const granted =
        pluginKey !== null &&
        pluginKey !== undefined &&
        (pluginService
          .getGrantedCapabilities(pluginKey)
          ?.includes(FACTORY_WORKER_CHAT_CAPABILITY) ??
          false)
      return factoryWorkerChatSessions.send(ptyId, text, granted)
    }
  )
  onFactoryWorkerPaneOpened((pane) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(FACTORY_WORKER_CHAT_CHANNELS.opened, pane)
      }
    }
  })
}
