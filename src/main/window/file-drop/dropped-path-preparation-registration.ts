import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type {
  PrepareDroppedPathsRequest,
  PreparedDroppedPaths,
  StoreLocalChatImageResult
} from '../../../shared/file-import/native-file-drop-preparation'
import type { IpcHandleRegistrar } from '../../ipc/lazy-ipc-handle-group'
import { abortWhenRendererGone } from '../../ipc/renderer-requests/renderer-lifetime-abort'
import type { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

export type LoadLocalChatAttachmentStore = () => Promise<AgentSessionAttachmentStore | null>
export type DroppedPathPreparationState = {
  store: RuntimeStore
  load: LoadLocalChatAttachmentStore
}

type DroppedPathPreparer = (
  request: PrepareDroppedPathsRequest
) => PreparedDroppedPaths | Promise<PreparedDroppedPaths>

let modulesPromise: Promise<{
  createQueueForSender: (
    sender: WebContents,
    load: LoadLocalChatAttachmentStore
  ) => DroppedPathPreparer
}> | null = null

function getModules() {
  if (!modulesPromise) {
    modulesPromise = Promise.all([
      import('./dropped-path-preparation'),
      import('./dragged-temp-file-copy'),
      import('./darwin-user-temp-dir')
    ]).then(
      ([
        { createDroppedPathPreparationQueue, windowDragTempCopyLane },
        { getDragTempCopyRoot },
        { getDarwinUserTempDir }
      ]) => ({
        createQueueForSender: (sender: WebContents, load: LoadLocalChatAttachmentStore) =>
          createDroppedPathPreparationQueue(
            {
              platform: process.platform,
              localChatAttachmentStore: load,
              getCopyEnvironment: async () => ({
                platform: process.platform,
                sourceTempRoot: await getDarwinUserTempDir(),
                copyRoot: getDragTempCopyRoot(getAppEnvironment().getPath('temp'))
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

/** Electron-free registration for dropped-path preparation and local chat image intake. */
export function registerDroppedPathPreparationOn(options: {
  ipc: IpcHandleRegistrar
  getActive: () => DroppedPathPreparationState
  isFullTrustSender: (sender: WebContents) => boolean
}): void {
  const { ipc, getActive, isFullTrustSender } = options
  ipc.handle(
    'fs:storeLocalChatImage',
    async (event, path: string, remainingMs: number): Promise<StoreLocalChatImageResult> => {
      if (!isFullTrustSender(event.sender)) {
        throw new Error('Chat images must come from a full app window')
      }
      const { store, load } = getActive()
      const lifetime = abortWhenRendererGone(event.sender)
      try {
        const { storeLocalChatImage } = await import('./local-chat-image')
        return await storeLocalChatImage(path, store, load, lifetime.signal, remainingMs)
      } finally {
        lifetime.dispose()
      }
    }
  )
  ipc.handle(
    'fs:prepareDroppedPaths',
    async (event: IpcMainInvokeEvent, args: unknown): Promise<PreparedDroppedPaths> => {
      if (!isFullTrustSender(event.sender)) {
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
      return createQueueForSender(event.sender, getActive().load)(args)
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
