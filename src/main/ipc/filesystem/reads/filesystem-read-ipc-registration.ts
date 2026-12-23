import {
  FILESYSTEM_CONTENT_SEARCH_CHANNELS,
  FILESYSTEM_READ_CHANNELS,
  FILESYSTEM_SEARCH_CHANNELS,
  LOCAL_LOG_TAIL_CHANNELS
} from '../../../../shared/backend/backend-filesystem-ipc-channels'
import type { ConvertedImageDestination } from '../../../../shared/native-chat/input/composer/agent-inline-image-types'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import {
  abortWhenRendererGone,
  RENDERER_GONE_MESSAGE
} from '../../renderer-requests/renderer-lifetime-abort'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { LazyFilesystemIpcGroupRegistrar } from '../source-control/filesystem-git-ipc-registration'
import {
  clearFilesystemChannels,
  type FilesystemIpcRegistrar
} from '../watchers/filesystem-watcher-ipc-registration'

/** Clears and lazily registers read, search, content search, and local log tail groups on Electron `ipcMain` or the backend registrar. */
export function registerFilesystemReadAndSearchHandlersOn(
  context: FilesystemHandlerContext,
  registrar: FilesystemIpcRegistrar,
  registerLazy: LazyFilesystemIpcGroupRegistrar,
  options?: { onLocalLogTailLoaded?: () => void }
): void {
  const registerGroup = (
    channels: readonly string[],
    load: (ipc: IpcHandleRegistrar) => Promise<void>
  ): void => {
    clearFilesystemChannels(registrar, channels)
    registerLazy(channels, load)
  }

  registerGroup(FILESYSTEM_READ_CHANNELS, async (ipc) => {
    const { registerFilesystemReadHandlers } = await import('./filesystem-read-handlers')
    registerFilesystemReadHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_SEARCH_CHANNELS, async (ipc) => {
    const { registerFilesystemSearchHandlers } =
      await import('../search/filesystem-search-handlers')
    registerFilesystemSearchHandlers(context, ipc)
  })
  registerGroup(FILESYSTEM_CONTENT_SEARCH_CHANNELS, async (ipc) => {
    const { registerFilesystemContentSearchHandler } =
      await import('../search/filesystem-content-search-handler')
    registerFilesystemContentSearchHandler(context, ipc)
  })
  registerGroup(LOCAL_LOG_TAIL_CHANNELS, async (ipc) => {
    const { registerLocalLogTailHandlers } = await import('./local-log-tail')
    options?.onLocalLogTailLoaded?.()
    registerLocalLogTailHandlers(context.store, ipc)
  })
}

/** Refuses or discards converted temp copies if the requesting renderer went away across awaits. */
export async function saveConvertedImageForSender(
  sender: Parameters<typeof abortWhenRendererGone>[0] & { isDestroyed?: () => boolean },
  args: { name: string; bytes: Uint8Array; destination: ConvertedImageDestination }
): Promise<string> {
  if (sender.isDestroyed?.()) {
    throw new Error(RENDERER_GONE_MESSAGE)
  }
  const lifetime = abortWhenRendererGone(sender)
  try {
    const { discardConvertedAgentImages, saveConvertedAgentImage } =
      await import('../../../native-chat/image-conversion/converted-agent-image-save')
    if (sender.isDestroyed?.() || lifetime.signal.aborted) {
      throw new Error(RENDERER_GONE_MESSAGE)
    }
    const filePath = await saveConvertedAgentImage(args)
    if (sender.isDestroyed?.() || lifetime.signal.aborted) {
      await discardConvertedAgentImages([filePath])
      throw new Error(RENDERER_GONE_MESSAGE)
    }
    return filePath
  } finally {
    lifetime.dispose()
  }
}
