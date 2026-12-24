import type { AgentSessionAttachmentUploadProgressEvent } from '../../../../../shared/agent-session/agent-session-attachments'

// Two targets can transfer one source path at the same time: a send and a retry resolve
// different pairing revisions, and the per-target uploads map only dedupes equal targets.
const transfersByPath = new Map<string, Set<Promise<void>>>()
export const listenersByPath = new Map<string, Set<(path: string) => void>>()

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
  states: ReadonlyMap<string, { status: string }>,
  signal?: AbortSignal
): Promise<void> {
  while (states.get(path)?.status === 'uploading') {
    if (signal?.aborted) {
      return
    }
    // One settled transfer is enough to re-check the state; the retry coordinator separately
    // drains every transfer. No tracked transfer yet: yield instead of spinning.
    const settled = transfersByPath.get(path)?.size
      ? awaitAnyStagedUploadTransfer(path)
      : new Promise<void>((resolve) => setTimeout(resolve, 0))
    if (!signal) {
      await settled
      continue
    }
    let onAbort: (() => void) | undefined
    await Promise.race([
      settled,
      new Promise<void>((resolve) => {
        onAbort = () => resolve()
        if (signal.aborted) {
          resolve()
        } else {
          signal.addEventListener('abort', onAbort, { once: true })
        }
      })
    ])
    if (onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

/** Waits while the path is uploading and reports whether this flow may claim it now. */
export async function admitUploadClaim(
  path: string,
  states: ReadonlyMap<string, { status: string }>,
  eligible: () => boolean,
  refresh: () => void,
  signal?: AbortSignal
): Promise<boolean> {
  while (eligible()) {
    await awaitUploadAdmission(path, states, signal)
    refresh()
    if (signal?.aborted) {
      return false
    }
    if (eligible() && states.get(path)?.status !== 'uploading') {
      return true
    }
  }
  return false
}

export function subscribeStagedUploadPaths(
  paths: readonly string[],
  listener: (path: string) => void
): () => void {
  for (const path of paths) {
    const set = listenersByPath.get(path) ?? new Set<(path: string) => void>()
    void (listenersByPath.set(path, set), set.add(listener))
  }
  return () => {
    for (const path of paths) {
      const set = listenersByPath.get(path)
      void (set?.delete(listener), !set?.size && listenersByPath.delete(path))
    }
  }
}

let progressSubscribed = false

export function ensureStagedUploadProgressSubscription(
  states: ReadonlyMap<
    string,
    { status: string; sentBytes?: number; totalBytes?: number; requestId?: string }
  >,
  updateIfCurrent: (path: string, id: string, next: never) => void
): void {
  const sub =
    typeof window === 'undefined'
      ? undefined
      : window.api?.fs?.onAgentSessionAttachmentUploadProgress
  if (progressSubscribed || typeof sub !== 'function') {
    return
  }
  progressSubscribed = true
  sub((e: AgentSessionAttachmentUploadProgressEvent) => {
    const cur = states.get(e.sourcePath)
    if (
      cur?.status === 'uploading' &&
      (cur.sentBytes !== e.sentBytes || cur.totalBytes !== e.totalBytes)
    ) {
      updateIfCurrent(e.sourcePath, e.requestId, { status: 'uploading', ...e } as never)
    }
  })
}
