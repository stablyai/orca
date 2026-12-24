import { useCallback, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { runWithUploadSlot } from './native-chat-staged-upload-queue'
import {
  admitUploadClaim,
  ensureStagedUploadProgressSubscription,
  listenersByPath,
  subscribeStagedUploadPaths,
  trackStagedUploadTransfer
} from './native-chat-staged-upload-transfers'
export { subscribeStagedUploadPaths }
export { uploadProgressPercent } from './native-chat-staged-upload-transfers'
import * as failure from './native-chat-staged-upload-failure'

type Owner = NativeChatRuntimeSessionAttachmentOwner
export type NativeChatStagedUploadState =
  | { status: 'uploading'; sentBytes: number; totalBytes: number; requestId: string }
  | failure.FailedStagedUploadState

export type StagedUploadStore = {
  scope: string
  paths: Set<string>
  uploads: Map<string, Map<string, Promise<string>>>
  activeRequests: Map<string, Set<string>>
}

export const uploadStates = new Map<string, NativeChatStagedUploadState>()
let retryHandler: ((s: string, o: Owner, p: string) => void) | null = null

export const setNativeChatStagedUploadRetryHandler = (h: NonNullable<typeof retryHandler>) =>
  void (retryHandler = h)
export const getNativeChatStagedUploadState = (p: string) => uploadStates.get(p)
export const retryNativeChatStagedUpload = (p: string): void => {
  const st = uploadStates.get(p)
  void (st?.status === 'failed' && st.retryable !== false && retryHandler?.(st.scope, st.owner, p))
}
export function setNativeChatStagedUploadState(p: string, next?: NativeChatStagedUploadState) {
  const prev = uploadStates.get(p)
  void (next ? uploadStates.set(p, next) : uploadStates.delete(p))
  failure.syncHostWatches(prev, next, uploadStates, retryNativeChatStagedUpload)
  listenersByPath.get(p)?.forEach((l) => l(p))
}

const failStagedPaths = (
  current: () => StagedUploadStore,
  owner: Owner,
  paths: readonly string[],
  reason: string,
  cause?: unknown
): void =>
  failure.failPaths(
    current(),
    uploadStates,
    setNativeChatStagedUploadState,
    owner,
    paths,
    reason,
    cause
  )

const updateIfCurrent = (p: string, id: string, next?: NativeChatStagedUploadState): void => {
  const cur = uploadStates.get(p)
  if (cur?.status === 'uploading' && cur.requestId === id) {
    setNativeChatStagedUploadState(p, next)
  }
}

export function useNativeChatStagedUploadState(
  path?: string
): NativeChatStagedUploadState | undefined {
  const subscribe = useCallback(
    (l: () => void) => (path ? subscribeStagedUploadPaths([path], l) : () => {}),
    [path]
  )
  const snap = useCallback(() => (path ? uploadStates.get(path) : undefined), [path])
  return useSyncExternalStore(subscribe, snap, () => undefined)
}

export async function startUploadsForOwner(
  current: () => StagedUploadStore,
  owner: Owner,
  paths: readonly string[],
  onSettled?: (path: string) => void,
  signal?: AbortSignal
) {
  const uploader = await import('../attachments/uploads/native-chat-session-attachment-upload')
  await failure.loadNativeChatStagedUploadHostWait()
  const prepared = await uploader.prepareNativeChatSessionAttachmentUpload(owner)
  if (!prepared.ok) {
    return prepared
  }
  ensureStagedUploadProgressSubscription(uploadStates, updateIfCurrent)
  let ownerFiles = current()
  const target = prepared.target
  const key = JSON.stringify(target)
  let uploads = ownerFiles.uploads.get(key) ?? new Map<string, Promise<string>>()
  ownerFiles.uploads.set(key, uploads)
  // This call's own transfers, so a shared-cache deletion cannot lose a result still observed.
  const requested = new Map<string, Promise<string>>()
  const ownRequests = new Map<string, string>()
  const adoptedAtEntry = new Set<string>()
  paths.forEach(
    (p) => void (uploads.get(p) && requested.set(p, uploads.get(p)!) && adoptedAtEntry.add(p))
  )
  for (const source of paths.filter((p) => ownerFiles.paths.has(p) && !uploads.has(p))) {
    const eligible = () => ownerFiles.paths.has(source) && !uploads.has(source)
    const refresh = () => {
      void (
        (ownerFiles = current()),
        (uploads = ownerFiles.uploads.get(key) ?? new Map<string, Promise<string>>()),
        ownerFiles.uploads.set(key, uploads)
      )
    }
    // The helper's grant and this claim are a microtask apart, so re-check state in this turn.
    let claimed = false
    while (!claimed && eligible() && !signal?.aborted) {
      claimed =
        (await admitUploadClaim(source, uploadStates, eligible, refresh, signal)) &&
        eligible() &&
        uploadStates.get(source)?.status !== 'uploading'
    }
    if (!claimed) {
      // Another flow claimed it: adopt its transfer instead of starting a duplicate.
      void (uploads.get(source) && requested.set(source, uploads.get(source)!))
      continue
    }
    const requestId = createUuidV4()
    ownRequests.set(source, requestId)
    const requests = ownerFiles.activeRequests.get(source) ?? new Set<string>()
    requests.add(requestId)
    ownerFiles.activeRequests.set(source, requests)
    setNativeChatStagedUploadState(source, {
      status: 'uploading',
      sentBytes: 0,
      totalBytes: 0,
      requestId
    })
    const clearReq = (): void => {
      const a = current().activeRequests.get(source)
      void (a?.delete(requestId), !a?.size && current().activeRequests.delete(source))
    }
    const saved = runWithUploadSlot(target.environmentId, requestId, () =>
      uploader.uploadNativeChatSessionAttachmentPaths([source], target, requestId)
    ).then(
      (res) => {
        clearReq()
        const up = res.uploaded.find((f) => f.sourcePath === source)
        if (up) {
          updateIfCurrent(source, requestId)
          return up.path
        }
        throw failure.uploadResultFailureError(res, source)
      },
      (ipcErr) => {
        throw failure.sanitizeUploadIpcError(ipcErr)
      }
    )
    uploads.set(source, saved)
    requested.set(source, saved)
    void saved.catch((err) => {
      clearReq()
      const store = current()
      if (store.uploads.get(key)?.get(source) === saved) {
        store.uploads.get(key)?.delete(source)
      }
      const msg =
        failure.readStagedUploadRefusal(err) && err instanceof Error
          ? err.message
          : extractIpcErrorMessage(err, 'Upload failed.')
      updateIfCurrent(
        source,
        requestId,
        store.paths.has(source) ? failure.failedState(msg, store.scope, owner, err) : undefined
      )
    })
    // Registered after the failure handler: reactions run in order, so awaiting it waits for
    // that handler's state update.
    trackStagedUploadTransfer(source, saved, onSettled)
  }
  return {
    ok: true as const,
    key,
    uploads,
    transfers: requested,
    requests: ownRequests,
    adopted: adoptedAtEntry
  }
}

export async function runStagedUploadsForOwner(
  current: () => StagedUploadStore,
  owner: Owner,
  paths: readonly string[]
): Promise<void> {
  try {
    const started = await startUploadsForOwner(current, owner, paths)
    if (!started.ok) {
      failStagedPaths(
        current,
        owner,
        paths,
        started.notice,
        failure.oldHostUploadError(started.notice)
      )
    }
  } catch (err) {
    failStagedPaths(current, owner, paths, extractIpcErrorMessage(err, 'Upload failed.'), err)
  }
}
