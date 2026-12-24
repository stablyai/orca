import { useCallback, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { AgentSessionAttachmentUploadProgressEvent } from '../../../../../shared/agent-session/agent-session-attachments'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { abortStagedUploadRequests, runWithUploadSlot } from './native-chat-staged-upload-queue'
import {
  abortError,
  awaitUploadAdmission,
  trackStagedUploadTransfer
} from './native-chat-staged-upload-transfers'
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

const uploadStates = new Map<string, NativeChatStagedUploadState>()
const listenersByPath = new Map<string, Set<(path: string) => void>>()
let progressSubscribed = false,
  retryHandler: ((s: string, o: Owner, p: string) => void) | null = null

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

const updateIfCurrent = (p: string, id: string, next?: NativeChatStagedUploadState): void => {
  const cur = uploadStates.get(p)
  if (cur?.status === 'uploading' && cur.requestId === id) {
    setNativeChatStagedUploadState(p, next)
  }
}

function ensureProgressSubscription(): void {
  const sub =
    typeof window === 'undefined'
      ? undefined
      : window.api?.fs?.onAgentSessionAttachmentUploadProgress
  if (progressSubscribed || typeof sub !== 'function') {
    return
  }
  progressSubscribed = true
  sub((e: AgentSessionAttachmentUploadProgressEvent) => {
    const cur = uploadStates.get(e.sourcePath)
    if (
      cur?.status === 'uploading' &&
      (cur.sentBytes !== e.sentBytes || cur.totalBytes !== e.totalBytes)
    ) {
      updateIfCurrent(e.sourcePath, e.requestId, { status: 'uploading', ...e })
    }
  })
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

async function startUploadsForOwner(
  current: () => StagedUploadStore,
  owner: Owner,
  paths: readonly string[],
  onSettled?: (path: string) => void
) {
  const uploader = await import('../attachments/uploads/native-chat-session-attachment-upload')
  await failure.loadNativeChatStagedUploadHostWait()
  const prepared = await uploader.prepareNativeChatSessionAttachmentUpload(owner)
  if (!prepared.ok) {
    return prepared
  }
  ensureProgressSubscription()
  let ownerFiles = current()
  const target = prepared.target
  const key = JSON.stringify(target)
  let uploads = ownerFiles.uploads.get(key) ?? new Map<string, Promise<string>>()
  ownerFiles.uploads.set(key, uploads)
  // This call's own transfers, so a shared-cache deletion cannot lose a result still observed.
  const requested = new Map<string, Promise<string>>()
  paths.forEach((p) => void (uploads.get(p) && requested.set(p, uploads.get(p)!)))
  for (const source of paths.filter((p) => ownerFiles.paths.has(p) && !uploads.has(p))) {
    // Re-check after every wait, in the claim's own turn: another waiter may have claimed first.
    const eligible = () => ownerFiles.paths.has(source) && !uploads.has(source)
    let claimed = false
    while (!claimed && eligible()) {
      await awaitUploadAdmission(source, uploadStates)
      // A scope merge may have made another store canonical while this flow waited.
      ownerFiles = current()
      uploads = ownerFiles.uploads.get(key) ?? new Map<string, Promise<string>>()
      ownerFiles.uploads.set(key, uploads)
      claimed = eligible() && uploadStates.get(source)?.status !== 'uploading'
    }
    if (!claimed) {
      continue
    }
    const requestId = createUuidV4()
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
  return { ok: true as const, key, uploads, transfers: requested }
}

const failPaths = (
  current: () => StagedUploadStore,
  owner: Owner,
  paths: readonly string[],
  reason: string,
  cause?: unknown
): void => {
  const store = current()
  for (const p of paths) {
    if (store.paths.has(p) && uploadStates.get(p)?.status !== 'uploading') {
      setNativeChatStagedUploadState(p, failure.failedState(reason, store.scope, owner, cause))
    }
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
      failPaths(current, owner, paths, started.notice, failure.oldHostUploadError(started.notice))
    }
  } catch (err) {
    failPaths(current, owner, paths, extractIpcErrorMessage(err, 'Upload failed.'), err)
  }
}

export type StagedUploadPrepareControls = { onProgress?: () => void; signal?: AbortSignal }

export async function prepareStagedInputUploads<
  T extends {
    text: string
    attachments?: readonly { path: string; connectionId?: string | null }[]
  }
>(
  current: () => StagedUploadStore,
  input: T,
  paths: readonly string[],
  session: { sessionId: string; runtimeEnvironmentId: string },
  controls?: StagedUploadPrepareControls,
  canAbort?: (path: string) => boolean
): Promise<T> {
  const signal = controls?.signal
  if (signal?.aborted) {
    throw abortError(signal.reason)
  }
  const { resolveNativeChatRuntimeSessionAttachmentOwner } =
    await import('../attachments/uploads/native-chat-attachment-owner')
  const owner = resolveNativeChatRuntimeSessionAttachmentOwner(session)
  if (owner.kind !== 'runtime-session') {
    throw new Error('The chat attachment host is unavailable.')
  }
  const settled = new Set<string>()
  const started = await startUploadsForOwner(current, owner, paths, (p) => settled.add(p))
  if (!started.ok) {
    const err = failure.oldHostUploadError(started.notice)
    failPaths(current, owner, paths, started.notice, err)
    throw err
  }
  const abortNow = () => {
    const isStalled = signal?.reason === 'stalled'
    const targets = paths.filter((p) => !settled.has(p) && (isStalled || !canAbort || canAbort(p)))
    const store = current()
    abortStagedUploadRequests(store.activeRequests, targets)
    targets.forEach((p) => {
      store.uploads.get(started.key)?.delete(p)
      setNativeChatStagedUploadState(
        p,
        isStalled && store.paths.has(p)
          ? failure.failedState('Upload stalled', store.scope, owner)
          : undefined
      )
    })
    return abortError(signal?.reason)
  }
  if (signal?.aborted) {
    throw abortNow()
  }
  const lastBytes = new Map(
    paths.map((p) => {
      const st = uploadStates.get(p)
      return [p, st?.status === 'uploading' ? st.sentBytes : 0] as const
    })
  )
  let ended = false
  const unsubscribe = controls?.onProgress
    ? subscribeStagedUploadPaths(paths, (p) => {
        const st = !ended && !signal?.aborted ? uploadStates.get(p) : undefined
        if (st?.status === 'uploading' && st.sentBytes > (lastBytes.get(p) ?? 0)) {
          lastBytes.set(p, st.sentBytes)
          controls.onProgress?.()
        }
      })
    : () => {}
  let onAbort: (() => void) | undefined
  try {
    const uploadsPromise = Promise.all(
      paths.map(async (p) => {
        const remote = await started.transfers.get(p)!
        settled.add(p)
        void (!ended && !signal?.aborted && controls?.onProgress?.())
        return [p, remote] as const
      })
    )
    const entries = await (
      signal
        ? new Promise<readonly (readonly [string, string])[]>((resolve, reject) => {
            onAbort = () => reject(abortNow())
            if (signal.aborted) {
              return onAbort()
            }
            signal.addEventListener('abort', onAbort, { once: true })
            void uploadsPromise.then(resolve, reject)
          })
        : uploadsPromise
    ).catch((err) => {
      throw failure.enrichPrepareFailure(err, uploadStates, current().scope, owner, paths)
    })
    return failure.rewriteUploadedStagedInput(input, new Map(entries))
  } finally {
    ended = true
    unsubscribe()
    void (onAbort && signal?.removeEventListener('abort', onAbort))
  }
}
