import type { RuntimeImportProgressHandlers } from '@/runtime/files/imports/runtime-upload-progress-tracker'
import {
  openTransferProgressPanel,
  type TransferPanelScope,
  type TransferProgressPanelHandle
} from './open-transfer-progress-panel'

export type UploadProgressPanel = {
  progress: RuntimeImportProgressHandlers
  /** Tears the panel down for a flow that failed before it could settle. */
  close: () => void
}

/** Import progress handlers that drive one upload panel; it opens once rows exist. */
export function createUploadProgressPanel(scope?: TransferPanelScope): UploadProgressPanel {
  let panel: TransferProgressPanelHandle | null = null
  // Why: per row, since a path dropped twice is two rows and can be cancelled once.
  const cancelledUploadIds = new Set<string>()
  const startedUploadIds = new Set<string>()
  const cancelRow = (uploadId: string): void => {
    cancelledUploadIds.add(uploadId)
    // Why: a row still waiting its turn has sent nothing, so there is no remote result to wait for.
    if (!startedUploadIds.has(uploadId)) {
      panel?.updateRow(uploadId, { status: 'cancelled' })
      return
    }
    panel?.markCancelling(uploadId)
    void window.api.fs.cancelRuntimeUpload({ uploadId }).catch(() => {})
  }
  return {
    progress: {
      onStart: (rows) => {
        // Why: a drop that stages nothing never flashes an empty panel.
        if (rows.length === 0) {
          return
        }
        panel = openTransferProgressPanel(
          rows.map((row) => ({
            transferId: row.uploadId,
            name: row.name,
            sentBytes: 0,
            totalBytes: row.totalBytes,
            status: 'active' as const,
            ...(row.kind ? { kind: row.kind } : {})
          })),
          cancelRow,
          scope
        )
      },
      onRowStarted: (uploadId) => {
        startedUploadIds.add(uploadId)
      },
      onRowProgress: (uploadId, sentBytes) => panel?.updateRow(uploadId, { sentBytes }),
      // Why: the import attributes the outcome; a click alone does not make a failure a cancel.
      onRowSettled: (uploadId, status) => panel?.updateRow(uploadId, { status }),
      isCancelled: (uploadId) => cancelledUploadIds.has(uploadId),
      onFinish: () => panel?.settle()
    },
    close: () => panel?.close()
  }
}
