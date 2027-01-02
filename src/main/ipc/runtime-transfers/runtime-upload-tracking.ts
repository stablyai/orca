import type { WebContents } from 'electron'
import {
  RUNTIME_UPLOAD_CANCELED_MESSAGE,
  type RuntimeUploadProgressEvent
} from '#shared/file-import/runtime-upload-staging-contract'

const RUNTIME_UPLOAD_PROGRESS_CHANNEL = 'fs:runtimeUploadProgress'

type UploadSender = Pick<WebContents, 'id' | 'send' | 'isDestroyed'>

// Keyed by sender too, so one window can never cancel another window's upload.
const activeUploads = new Map<string, AbortController>()

function uploadKey(senderId: number, uploadId: string): string {
  return `${senderId}:${uploadId}`
}

/** Registers one file upload for cancel and progress; call `end` when it settles. */
export function trackRuntimeUpload(
  sender: UploadSender,
  uploadId: string
): { signal: AbortSignal; reportProgress: (sentBytes: number) => void; end: () => void } {
  const key = uploadKey(sender.id, uploadId)
  const controller = new AbortController()
  activeUploads.set(key, controller)
  return {
    signal: controller.signal,
    reportProgress: (sentBytes) => {
      if (sender.isDestroyed()) {
        return
      }
      const event: RuntimeUploadProgressEvent = { uploadId, sentBytes }
      sender.send(RUNTIME_UPLOAD_PROGRESS_CHANNEL, event)
    },
    end: () => {
      // Finished uploads are forgotten: a late cancel has nothing to stop.
      if (activeUploads.get(key) === controller) {
        activeUploads.delete(key)
      }
    }
  }
}

export function cancelRuntimeUpload(senderId: number, uploadId: string): void {
  activeUploads
    .get(uploadKey(senderId, uploadId))
    ?.abort(new Error(RUNTIME_UPLOAD_CANCELED_MESSAGE))
}
