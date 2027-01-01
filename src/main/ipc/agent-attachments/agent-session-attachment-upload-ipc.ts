import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { translateMain } from '../../i18n/main-i18n'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentUploadProgressEvent,
  AgentSessionAttachmentUploadTarget
} from '#shared/agent-session/agent-session-attachments'
import {
  resolveAttachmentEnvironmentId,
  uploadExternalPathsToAgentSessionAttachments
} from './agent-session-attachment-upload'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { createSenderScopedRequestCancellations } from '../renderer-requests/sender-scoped-request-cancellation'

const UPLOAD_PROGRESS_THROTTLE_MS = 250

export function registerAgentSessionAttachmentUploadHandlers(
  ipc: IpcHandleRegistrar,
  isHostWindowDocument: (event: Parameters<IpcHandleListener>[0]) => boolean
): void {
  const cancellations = createSenderScopedRequestCancellations()

  ipc.handle(
    'fs:uploadPathsToAgentSessionAttachments',
    async (
      event,
      args: AgentSessionAttachmentUploadTarget & { paths: string[]; requestId?: string }
    ): Promise<AgentSessionAttachmentPathUploadResult> => {
      const userDataPath = getAppEnvironment().getPath('userData')
      const fromWindow = isHostWindowDocument(event)
      // Abort on reload/close or explicit chip removal; the server sweeps abandoned part files.
      const requestController = cancellations.begin(event, args.requestId)
      const lifetime = requestController ? null : abortWhenRendererGone(event.sender)
      const lastEmittedAt = new Map<string, number>()
      const emitProgress = args.requestId
        ? (p: Omit<AgentSessionAttachmentUploadProgressEvent, 'requestId'>): void => {
            const now = Date.now()
            const prev = lastEmittedAt.get(p.sourcePath)
            if (
              event.sender.isDestroyed() ||
              (p.sentBytes > 0 &&
                p.sentBytes < p.totalBytes &&
                prev !== undefined &&
                now - prev < UPLOAD_PROGRESS_THROTTLE_MS)
            ) {
              return
            }
            lastEmittedAt.set(p.sourcePath, now)
            event.sender.send('agentSessionAttachment:uploadProgress', {
              requestId: args.requestId!,
              ...p
            })
          }
        : undefined
      try {
        return await uploadExternalPathsToAgentSessionAttachments(
          {
            ...args,
            environmentId: await resolveAttachmentEnvironmentId(userDataPath, args.environmentId),
            userDataPath,
            fromWindow,
            signal: requestController?.signal ?? lifetime?.signal,
            translate: translateMain,
            onProgress: emitProgress
          },
          args.paths
        )
      } finally {
        cancellations.finish(event, args.requestId, requestController)
        lifetime?.dispose()
      }
    }
  )

  ipc.handle('fs:abortAgentSessionAttachmentUpload', (event, args: { requestId: string }): void => {
    if (args?.requestId) {
      cancellations.cancel(event, args.requestId)
    }
  })
}
