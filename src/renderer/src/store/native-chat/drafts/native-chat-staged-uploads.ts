import { useCallback, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '#shared/identifiers/non-secure-context-uuid'
import type { AgentSessionAttachmentUploadProgressEvent } from '#shared/agent-session/agent-session-attachments'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { NativeChatRuntimeSessionAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'
import {
  abortStagedUploadRequests,
  runWithUploadSlot,
  stagedUploadDistroFor
} from './native-chat-staged-upload-queue'
import * as failure from './native-chat-staged-upload-failure'
import { stagedUploadTelemetry } from '@/diagnostics/telemetry/remote-outcome-telemetry'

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
let progressSubscribed = false
let retryHandler: ((s: string, o: Owner, p: string) => void) | null = null

export const setNativeChatStagedUploadRetryHandler = (h: NonNullable<typeof retryHandler>) =>
  void (retryHandler = h)
export const getNativeChatStagedUploadState = (p: string) => uploadStates.get(p)
export const retryNativeChatStagedUpload = (p: string): void => {
  const st = uploadStates.get(p)
  if (st?.status === 'failed' && st.retryable !== false) {
    retryHandler?.(st.scope, st.owner, p)
  }
}
export function setNativeChatStagedUploadState(p: string, next?: NativeChatStagedUploadState) {
  const prev = uploadStates.get(p)
  void (next ? uploadStates.set(p, next) : uploadStates.delete(p))
  failure.syncHostWatches(prev, next, uploadStates, retryNativeChatStagedUpload)
  listenersByPath.get(p)?.forEach((l) => l(p))
}

const updateIfCurrent = (p: string, id: string, next?: NativeChatStagedUploadState): boolean => {
  const cur = uploadStates.get(p)
  if (cur?.status === 'uploading' && cur.requestId === id) {
    setNativeChatStagedUploadState(p, next)
    return true
  }
  return false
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
    listenersByPath.set(path, set)
    set.add(listener)
  }
  return () => {
    for (const path of paths) {
      const set = listenersByPath.get(path)
      set?.delete(listener)
      void (!set?.size && listenersByPath.delete(path))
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

export const uploadProgressPercent = (st?: NativeChatStagedUploadState) =>
  st?.status !== 'uploading'
    ? undefined
    : st.totalBytes > 0
      ? Math.min(100, Math.round((st.sentBytes / st.totalBytes) * 100))
      : 0

async function startUploadsForOwner(
  current: () => StagedUploadStore,
  owner: Owner,
  paths: readonly string[],
  onOwnerSelected?: (owner: Owner) => void
) {
  const uploader =
    await import('@/store/native-chat/attachments/native-chat-session-attachment-upload')
  const { continuedNativeChatRuntimeSessionAttachmentOwner } =
    await import('@/store/native-chat/attachments/native-chat-attachment-owner')
  await failure.loadNativeChatStagedUploadHostWait()
  // Retry may follow a newer pairing only when it continues the same machine, not a replacement.
  // Record the owner before preparation can reject.
  const currentOwner = continuedNativeChatRuntimeSessionAttachmentOwner(owner)
  onOwnerSelected?.(currentOwner)
  // A restarted host can reject a runtime id the ready snapshot still carries. Recheck once
  // per retry batch, keeping the same session and pairing. A regained host just verified itself.
  const { scope } = current()
  const recheck = paths.some((path) => {
    const prior = uploadStates.get(path)
    return (
      failure.failedForTarget(prior, scope, currentOwner) &&
      !prior.unreachable &&
      prior.retryable !== false
    )
  })
  const [prepared, distroFor] = await Promise.all([
    uploader.prepareNativeChatSessionAttachmentUpload(currentOwner, { recheck }),
    stagedUploadDistroFor(paths)
  ])
  if (!prepared.ok) {
    return { ...prepared, owner: currentOwner }
  }
  ensureProgressSubscription()
  const ownerFiles = current()
  const target = prepared.target
  const key = JSON.stringify(target)
  const uploads = ownerFiles.uploads.get(key) ?? new Map<string, Promise<string>>()
  ownerFiles.uploads.set(key, uploads)
  for (const source of paths.filter((p) => ownerFiles.paths.has(p) && !uploads.has(p))) {
    const requestId = createUuidV4()
    const isRetry = stagedUploadTelemetry.begin(requestId, uploadStates.get(source)?.status)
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
      stagedUploadTelemetry.end(requestId)
      const a = current().activeRequests.get(source)
      a?.delete(requestId)
      void (!a?.size && current().activeRequests.delete(source))
    }
    const saved = runWithUploadSlot(target.environmentId, requestId, distroFor(source), () =>
      uploader.uploadNativeChatSessionAttachmentPaths([source], target, requestId)
    ).then(
      (res) => {
        clearReq()
        const up = res.uploaded.find((f) => f.sourcePath === source)
        if (up) {
          stagedUploadTelemetry.ok(updateIfCurrent(source, requestId), isRetry)
          return up.path
        }
        throw failure.uploadResultFailureError(res, source)
      },
      (ipcErr) => {
        throw failure.sanitizeUploadIpcError(ipcErr)
      }
    )
    uploads.set(source, saved)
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
      const next = store.paths.has(source)
        ? failure.failedState(msg, store.scope, currentOwner, err)
        : undefined
      const currentReq = updateIfCurrent(source, requestId, next)
      stagedUploadTelemetry.failed(currentReq, isRetry, next, 'transfer_failed')
    })
  }
  return { ok: true as const, key, uploads, owner: currentOwner }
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
    const prev = uploadStates.get(p)
    if (store.paths.has(p) && prev?.status !== 'uploading') {
      const next = failure.failedState(reason, store.scope, owner, cause)
      setNativeChatStagedUploadState(p, next)
      stagedUploadTelemetry.failed(true, prev?.status === 'failed', next, 'prepare_failed')
    }
  }
}

export async function runStagedUploadsForOwner(
  current: () => StagedUploadStore,
  owner: Owner,
  paths: readonly string[]
): Promise<void> {
  let attemptedOwner = owner
  const recordOwner = (selected: Owner) => void (attemptedOwner = selected)
  try {
    const started = await startUploadsForOwner(current, owner, paths, recordOwner)
    if (!started.ok) {
      const notice = started.notice
      failPaths(current, started.owner, paths, notice, failure.oldHostUploadError(notice))
    }
  } catch (err) {
    failPaths(current, attemptedOwner, paths, extractIpcErrorMessage(err, 'Upload failed.'), err)
  }
}

export type StagedUploadPrepareControls = { onProgress?: () => void; signal?: AbortSignal }

const abortError = (reason: unknown): Error =>
  new Error(reason === 'stalled' ? 'Upload stalled.' : 'Upload cancelled.')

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
    await import('@/store/native-chat/attachments/native-chat-attachment-owner')
  const owner = resolveNativeChatRuntimeSessionAttachmentOwner(session)
  if (owner.kind !== 'runtime-session') {
    throw new Error('The chat attachment host is unavailable.')
  }
  const started = await startUploadsForOwner(current, owner, paths)
  if (!started.ok) {
    const err = failure.oldHostUploadError(started.notice)
    failPaths(current, started.owner, paths, started.notice, err)
    throw err
  }
  const settled = new Set<string>()
  const abortNow = () => {
    const isStalled = signal?.reason === 'stalled'
    const targets = paths.filter((p) => !settled.has(p) && (isStalled || !canAbort || canAbort(p)))
    const store = current()
    abortStagedUploadRequests(store.activeRequests, targets)
    targets.forEach((p) => {
      const stalled = isStalled && store.paths.has(p)
      stagedUploadTelemetry.stalled(stalled, uploadStates.get(p))
      store.uploads.get(started.key)?.delete(p)
      setNativeChatStagedUploadState(
        p,
        stalled ? failure.failedState('Upload stalled', store.scope, started.owner) : undefined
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
        const remote = await started.uploads.get(p)!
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
      throw failure.enrichPrepareFailure(err, uploadStates, current().scope, started.owner, paths)
    })
    return failure.rewriteUploadedStagedInput(input, new Map(entries))
  } finally {
    ended = true
    unsubscribe()
    void (onAbort && signal?.removeEventListener('abort', onAbort))
  }
}
