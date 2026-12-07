import { app, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentUploadProgressEvent,
  AgentSessionAttachmentUploadTarget
} from '../../../shared/agent-session/agent-session-attachments'
import {
  resolveAttachmentEnvironmentId,
  uploadExternalPathsToAgentSessionAttachments
} from './agent-session-attachment-upload'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { createSenderScopedRequestCancellations } from '../renderer-requests/sender-scoped-request-cancellation'

const UPLOAD_PROGRESS_THROTTLE_MS = 250

export function registerAgentSessionAttachmentUploadHandlers(
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const cancellations = createSenderScopedRequestCancellations()

  ipc.handle(
    'fs:uploadPathsToAgentSessionAttachments',
    async (
      event,
      args: AgentSessionAttachmentUploadTarget & { paths: string[]; requestId?: string }
    ): Promise<AgentSessionAttachmentPathUploadResult> => {
      const userDataPath = app.getPath('userData')
      const requestId = args.requestId
      // Abort on reload/close or explicit chip removal; the server sweeps abandoned part files.
      const requestController = cancellations.begin(event, requestId)
      const lifetime = requestController ? null : abortWhenRendererGone(event.sender)
      const signal = requestController?.signal ?? lifetime?.signal
      const lastEmittedAt = new Map<string, number>()
      const emitProgress = requestId
        ? ({
            sourcePath,
            sentBytes,
            totalBytes
          }: Omit<AgentSessionAttachmentUploadProgressEvent, 'requestId'>): void => {
            if (event.sender.isDestroyed()) {
              return
            }
            const now = Date.now()
            const prev = lastEmittedAt.get(sourcePath)
            if (
              sentBytes > 0 &&
              sentBytes < totalBytes &&
              prev !== undefined &&
              now - prev < UPLOAD_PROGRESS_THROTTLE_MS
            ) {
              return
            }
            lastEmittedAt.set(sourcePath, now)
            event.sender.send('agentSessionAttachment:uploadProgress', {
              requestId,
              sourcePath,
              sentBytes,
              totalBytes
            })
          }
        : undefined
      try {
        return await uploadExternalPathsToAgentSessionAttachments(
          {
            ...args,
            environmentId: await resolveAttachmentEnvironmentId(userDataPath, args.environmentId),
            userDataPath,
            signal,
            onProgress: emitProgress
          },
          args.paths
        )
      } finally {
        cancellations.finish(event, requestId, requestController)
        lifetime?.dispose()
      }
    }
  )

  ipc.handle(
    'fs:abortAgentSessionAttachmentUpload',
    async (event, args: { requestId: string }): Promise<void> => {
      if (args?.requestId) {
        cancellations.cancel(event, args.requestId)
      }
    }
  )
}
