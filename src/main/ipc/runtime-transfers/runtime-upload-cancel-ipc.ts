import type { WebContents } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import {
  cancelRuntimeUpload,
  forgetRuntimeUploadCancellation,
  forgetRuntimeUploadCancellationsForSender,
  scopeRuntimeUploadId
} from './runtime-upload-cancellation'

type CancelSender = Pick<WebContents, 'id' | 'on' | 'once' | 'removeListener'>

const sendersWithCleanup = new WeakSet<CancelSender>()

function readUploadId(args: unknown): string | undefined {
  if (!args || typeof args !== 'object' || !('uploadId' in args)) {
    return undefined
  }
  return typeof args.uploadId === 'string' && args.uploadId.trim() !== ''
    ? args.uploadId
    : undefined
}

/** A reloaded or gone renderer can no longer release its remembered cancels. */
function forgetCancelsWhenRendererGoes(sender: CancelSender): void {
  if (sendersWithCleanup.has(sender)) {
    return
  }
  sendersWithCleanup.add(sender)
  const senderId = sender.id
  const lifetime = abortWhenRendererGone(sender)
  lifetime.signal.addEventListener(
    'abort',
    () => {
      lifetime.dispose()
      forgetRuntimeUploadCancellationsForSender(senderId)
      // A reload reuses WebContents, so its next cancel must arm cleanup again.
      sendersWithCleanup.delete(sender)
    },
    { once: true }
  )
}

export function registerRuntimeUploadCancelHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('fs:cancelRuntimeUpload', (event, args: unknown): void => {
    const uploadId = readUploadId(args)
    if (uploadId) {
      forgetCancelsWhenRendererGoes(event.sender)
      cancelRuntimeUpload(scopeRuntimeUploadId(event.sender.id, uploadId))
    }
  })

  ipc.handle('fs:releaseRuntimeUpload', (event, args: unknown): void => {
    const uploadId = readUploadId(args)
    if (uploadId) {
      forgetRuntimeUploadCancellation(scopeRuntimeUploadId(event.sender.id, uploadId))
    }
  })
}
