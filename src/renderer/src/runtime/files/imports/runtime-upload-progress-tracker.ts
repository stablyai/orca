export type RuntimeUploadProgressReport = { sentBytes: number; totalBytes: number }

export type RuntimeUploadProgressTracker = {
  /** Opens the window in which progress for this file is accepted. */
  beginFile: (fileSequence: number) => void
  /** Bytes of one file in flight; an event for a file that is not in flight is dropped. */
  reportFileProgress: (sentBytes: number, fileSequence: number | undefined) => void
  /** Called once a file is committed, so its bytes move from in-flight to done. */
  completeFile: (byteLength: number, fileSequence: number) => void
}

/** Committed files plus those in flight; a folder's small files upload side by side. */
export function createRuntimeUploadProgressTracker(
  totalBytes: number,
  report: (progress: RuntimeUploadProgressReport) => void
): RuntimeUploadProgressTracker {
  let completedBytes = 0
  let lastReported = -1
  // Electron does not order webContents.send against an invoke reply, so a file's last
  // progress event can land after completeFile; only files still in this map are counted.
  const inFlightBytes = new Map<number, number>()

  const emit = (): void => {
    let movedBytes = completedBytes
    for (const sentBytes of inFlightBytes.values()) {
      movedBytes += sentBytes
    }
    // Why: a source can grow between staging and upload, so the sum of what
    // actually moved may exceed the total staging measured.
    const sentBytes = Math.min(movedBytes, totalBytes)
    if (sentBytes === lastReported) {
      return
    }
    lastReported = sentBytes
    report({ sentBytes, totalBytes })
  }

  return {
    beginFile: (fileSequence) => {
      inFlightBytes.set(fileSequence, 0)
    },
    reportFileProgress: (sentBytes, fileSequence) => {
      if (fileSequence === undefined || !inFlightBytes.has(fileSequence)) {
        return
      }
      inFlightBytes.set(fileSequence, sentBytes)
      emit()
    },
    completeFile: (byteLength, fileSequence) => {
      inFlightBytes.delete(fileSequence)
      completedBytes += byteLength
      emit()
    }
  }
}

/** One row in the drop UI: everything the user dropped becomes exactly one. */
export type RuntimeImportProgressRow = {
  uploadId: string
  name: string
  totalBytes: number
  sourcePath: string
  kind?: 'file' | 'directory'
}

export type RuntimeImportProgressHandlers = {
  onStart: (rows: RuntimeImportProgressRow[]) => void
  /** The import began work on this row; until then a cancel has nothing on the runtime to stop. */
  onRowStarted?: (uploadId: string) => void
  onRowProgress: (uploadId: string, sentBytes: number) => void
  onRowSettled: (uploadId: string, status: 'done' | 'failed' | 'cancelled') => void
  onFinish: () => void
  /** Lets the import stop a source the user cancelled before it streams any file. */
  isCancelled?: (uploadId: string) => boolean
}

/** Bytes one dropped source will move; directory entries contribute nothing. */
export function sumSourceUploadBytes(source: {
  entries?: { kind: string; byteLength?: number }[]
}): number {
  let total = 0
  for (const entry of source.entries ?? []) {
    if (entry.kind === 'file') {
      total += entry.byteLength ?? 0
    }
  }
  return total
}

// Why: matches main's RuntimeUploadCancelledError, so a cancel reads the same from either side.
const UPLOAD_CANCELLED_REASON = 'Upload cancelled'

/** The user's cancel is what stopped this source, not a failure that came after the click. */
export function wasStoppedByCancel(
  handlers: RuntimeImportProgressHandlers | undefined,
  uploadId: string | undefined,
  reason: string
): boolean {
  return (
    uploadId !== undefined &&
    handlers?.isCancelled?.(uploadId) === true &&
    reason === UPLOAD_CANCELLED_REASON
  )
}

/** Throws the cancel reason once the user cancelled this source's row. */
export function stopIfCancelled(
  handlers: RuntimeImportProgressHandlers | undefined,
  uploadId: string | undefined
): void {
  if (uploadId !== undefined && handlers?.isCancelled?.(uploadId) === true) {
    throw new Error(UPLOAD_CANCELLED_REASON)
  }
}
