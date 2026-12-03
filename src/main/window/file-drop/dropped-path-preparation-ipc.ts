import { app, ipcMain, type BrowserWindow, type WebContents } from 'electron'
import type {
  PrepareDroppedPathsRequest,
  PreparedDroppedPaths
} from '../../../shared/file-import/native-file-drop-preparation'
import type { DroppedPathPreparationDeps } from './dropped-path-preparation'
import {
  hasFullTrustWindow,
  isFullTrustWindowSender,
  onAppWindowsChanged
} from '../app-window-registry'

type DroppedPathPreparer = (
  request: PrepareDroppedPathsRequest
) => PreparedDroppedPaths | Promise<PreparedDroppedPaths>

export function registerDroppedPathPreparation(
  mainWindow: BrowserWindow,
  localChatAttachmentStore?: DroppedPathPreparationDeps['localChatAttachmentStore']
): void {
  const prepareChannel = 'fs:prepareDroppedPaths'
  const mainWebContents = mainWindow.webContents
  const isWindowGone = (): boolean => mainWindow.isDestroyed() || mainWebContents.isDestroyed()
  ipcMain.removeHandler(prepareChannel)
  let modulesPromise: Promise<{
    createQueueForSender: (sender: WebContents) => DroppedPathPreparer
  }> | null = null
  const getModules = () => {
    if (!modulesPromise) {
      modulesPromise = Promise.all([
        import('./dropped-path-preparation'),
        import('./dragged-temp-file-copy'),
        import('./darwin-user-temp-dir'),
        import('../../ipc/renderer-requests/renderer-lifetime-abort')
      ]).then(
        ([
          { createDroppedPathPreparationQueue, windowDragTempCopyLane },
          { getDragTempCopyRoot },
          { getDarwinUserTempDir },
          { abortWhenRendererGone }
        ]) => ({
          createQueueForSender: (sender: WebContents) =>
            createDroppedPathPreparationQueue(
              {
                platform: process.platform,
                localChatAttachmentStore,
                getCopyEnvironment: async () => ({
                  platform: process.platform,
                  sourceTempRoot: await getDarwinUserTempDir(),
                  copyRoot: getDragTempCopyRoot(app.getPath('temp'))
                }),
                watchRenderer: () => abortWhenRendererGone(sender)
              },
              windowDragTempCopyLane
            )
        })
      )
    }
    return modulesPromise
  }
  const prepareHandler = async (
    event: Electron.IpcMainInvokeEvent,
    args: unknown
  ): Promise<PreparedDroppedPaths> => {
    const isMainFallback = !isWindowGone() && event.sender === mainWebContents
    if (!isFullTrustWindowSender(event.sender) && !isMainFallback) {
      throw new Error('Dropped paths must come from a full app window')
    }
    if (!isPrepareDroppedPathsRequest(args)) {
      throw new Error('Invalid dropped paths request')
    }
    const { createRejectedNativeFileDropPayload, validateNativeFileDropPaths } =
      await import('../../../shared/file-import/native-file-drop')
    const validation = validateNativeFileDropPaths(args.paths)
    if (validation.status === 'rejected') {
      return {
        paths: [],
        failures: [createRejectedNativeFileDropPayload(validation)]
      }
    }
    const { createQueueForSender } = await getModules()
    return createQueueForSender(event.sender)(args)
  }
  activePrepareUnsubscribe?.()
  activePrepareUnsubscribe = null
  ipcMain.handle(prepareChannel, prepareHandler)
  activePrepareHandler = prepareHandler
  const cleanupIfNoFullWindows = (): void => {
    // Late old-window close must not remove the replacement handler or retain its listener.
    if (activePrepareHandler !== prepareHandler) {
      unsubscribeWindowChange()
      return
    }
    if (hasFullTrustWindow()) {
      return
    }
    ipcMain.removeHandler(prepareChannel)
    activePrepareHandler = undefined
    activePrepareUnsubscribe = null
    unsubscribeWindowChange()
  }
  const unsubscribeWindowChange = onAppWindowsChanged((change) => {
    if (change.type === 'unregistered') {
      cleanupIfNoFullWindows()
    }
  })
  activePrepareUnsubscribe = unsubscribeWindowChange
  mainWindow.on('closed', cleanupIfNoFullWindows)
}

let activePrepareHandler: unknown
let activePrepareUnsubscribe: (() => void) | null = null

function isPrepareDroppedPathsRequest(value: unknown): value is PrepareDroppedPathsRequest {
  return (
    !!value &&
    typeof value === 'object' &&
    'consumer' in value &&
    (value.consumer === 'agent' ||
      value.consumer === 'main-reader' ||
      value.consumer === 'local-chat') &&
    'paths' in value &&
    Array.isArray(value.paths) &&
    value.paths.every((path: unknown) => typeof path === 'string')
  )
}
