// Two targets can transfer one source path at the same time: a send and a retry resolve
// different pairing revisions, and the per-target uploads map only dedupes equal targets.
const transfersByPath = new Map<string, Set<Promise<void>>>()

export const uploadProgressPercent = (
  st:
    | { status: 'uploading'; sentBytes: number; totalBytes: number }
    | { status: 'failed' }
    | undefined
): number | undefined =>
  st?.status !== 'uploading'
    ? undefined
    : st.totalBytes > 0
      ? Math.min(100, Math.round((st.sentBytes / st.totalBytes) * 100))
      : 0

export const abortError = (reason: unknown): Error =>
  new Error(reason === 'stalled' ? 'Upload stalled.' : 'Upload cancelled.')

/** Settles after every transfer recorded for the path; never rejects. */
export const stagedUploadTransfer = async (path: string): Promise<void> => {
  let transfers = transfersByPath.get(path)
  while (transfers?.size) {
    await Promise.all(transfers)
    // Re-read: a transfer recorded while waiting must also settle.
    transfers = transfersByPath.get(path)
  }
}

/** Settles when the next recorded transfer for the path settles; never rejects. */
export const awaitAnyStagedUploadTransfer = async (path: string): Promise<void> => {
  const transfers = transfersByPath.get(path)
  if (transfers?.size) {
    await Promise.race(transfers)
  }
}

/** Records a transfer whose rejection is already handled by its owner. */
export function trackStagedUploadTransfer(
  path: string,
  transfer: Promise<unknown>,
  onSettled?: (path: string) => void
): void {
  const recorded = transfer.then(
    () => undefined,
    () => undefined
  )
  const transfers = transfersByPath.get(path) ?? new Set<Promise<void>>()
  transfers.add(recorded)
  transfersByPath.set(path, transfers)
  void recorded.then(() => {
    transfers.delete(recorded)
    if (!transfers.size && transfersByPath.get(path) === transfers) {
      transfersByPath.delete(path)
    }
    onSettled?.(path)
  })
}

/**
 * One transfer per path at a time: waits while another flow's transfer is uploading. A
 * superseded attempt leaves a non-uploading state, so it never blocks. Callers re-check their
 * own eligibility after this resolves, in the same turn as they create the transfer.
 */
export async function awaitUploadAdmission(
  path: string,
  states: ReadonlyMap<string, { status: string }>
): Promise<void> {
  while (states.get(path)?.status === 'uploading') {
    // No transfer tracked yet: yield to the event loop instead of spinning. One settled transfer
    // is enough to re-check the state; the retry coordinator drains every transfer separately.
    await (transfersByPath.get(path)?.size
      ? awaitAnyStagedUploadTransfer(path)
      : new Promise<void>((resolve) => setTimeout(resolve, 0)))
  }
}
