import { app, ipcMain, type WebContents } from 'electron'
import type {
  PrepareDroppedPathsRequest,
  PreparedDroppedPaths
} from '../../../shared/file-import/native-file-drop-preparation'
import type { DroppedPathPreparationDeps } from './dropped-path-preparation'
import { isFullTrustWindowSender } from '../app-window-registry'

type DroppedPathPreparer = (
  request: PrepareDroppedPathsRequest
) => PreparedDroppedPaths | Promise<PreparedDroppedPaths>

let installed = false
let activeAttachmentStore: DroppedPathPreparationDeps['localChatAttachmentStore'] | undefined
let modulesPromise: Promise<{
  createQueueForSender: (sender: WebContents) => DroppedPathPreparer
}> | null = null

function getModules() {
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
              localChatAttachmentStore: activeAttachmentStore,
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

/** Process-scoped dropped-path IPC: installed once, survives main-window close, accepts any full window. */
export function registerDroppedPathPreparation(
  localChatAttachmentStore?: DroppedPathPreparationDeps['localChatAttachmentStore']
): void {
  activeAttachmentStore = localChatAttachmentStore
  if (installed) {
    return
  }
  installed = true
  const prepareChannel = 'fs:prepareDroppedPaths'
  ipcMain.removeHandler(prepareChannel)
  ipcMain.handle(
    prepareChannel,
    async (event: Electron.IpcMainInvokeEvent, args: unknown): Promise<PreparedDroppedPaths> => {
      if (!isFullTrustWindowSender(event.sender)) {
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
      const { approveUncPathsForSession } =
        await import('../../ipc/filesystem/access/unc-host-approval')
      approveUncPathsForSession(args.paths)
      const { createQueueForSender } = await getModules()
      return createQueueForSender(event.sender)(args)
    }
  )
}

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
