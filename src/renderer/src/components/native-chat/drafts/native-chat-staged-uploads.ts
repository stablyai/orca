import { useCallback, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { AgentSessionAttachmentUploadProgressEvent } from '../../../../../shared/agent-session/agent-session-attachments'
import { formatNativeChatFileReference } from '../../../../../shared/native-chat/input/composer/agent-image-paste'
import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { describeDropSkipReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { abortStagedUploadRequests, runWithUploadSlot } from './native-chat-staged-upload-queue'
import type * as HostWait from './native-chat-staged-upload-host-wait'

type Owner = NativeChatRuntimeSessionAttachmentOwner
export type NativeChatStagedUploadState =
  | { status: 'uploading'; sentBytes: number; totalBytes: number; requestId: string }
  // `unreachable`: failed while its host was down, so it retries when contact returns.
  | { status: 'failed'; reason: string; scope: string; owner: Owner; unreachable?: true }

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
let hostWait: typeof HostWait | null = null
const loadWait = async () => (hostWait ??= await import('./native-chat-staged-upload-host-wait'))

export const setNativeChatStagedUploadRetryHandler = (h: NonNullable<typeof retryHandler>) =>
  void (retryHandler = h)
export const getNativeChatStagedUploadState = (p: string) => uploadStates.get(p)
export const retryNativeChatStagedUpload = (p: string): void => {
  const st = uploadStates.get(p)
  if (st?.status === 'failed') {
    retryHandler?.(st.scope, st.owner, p)
  }
}
export function setNativeChatStagedUploadState(p: string, next?: NativeChatStagedUploadState) {
  const prev = uploadStates.get(p)
  void (next ? uploadStates.set(p, next) : uploadStates.delete(p))
  if (hostWait && [prev, next].some((st) => st?.status === 'failed' && st.unreachable)) {
    hostWait.syncNativeChatStagedUploadHostWatches(uploadStates, retryNativeChatStagedUpload)
  }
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

function subscribeStagedUploadPaths(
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
    (listener: () => void) => (path ? subscribeStagedUploadPaths([path], listener) : () => {}),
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
  paths: readonly string[]
) {
  const uploader = await import('../attachments/uploads/native-chat-session-attachment-upload')
  const { failedNativeChatStagedUpload: failedUpload } = await loadWait()
  const prepared = await uploader.prepareNativeChatSessionAttachmentUpload(owner)
  if (!prepared.ok) {
    return prepared
  }
  ensureProgressSubscription()
  const ownerFiles = current()
  const target = prepared.target
  const key = JSON.stringify(target)
  const uploads = ownerFiles.uploads.get(key) ?? new Map<string, Promise<string>>()
  ownerFiles.uploads.set(key, uploads)
  for (const source of paths.filter((p) => ownerFiles.paths.has(p) && !uploads.has(p))) {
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
      a?.delete(requestId)
      void (!a?.size && current().activeRequests.delete(source))
    }
    const saved = runWithUploadSlot(target.environmentId, requestId, () =>
      uploader.uploadNativeChatSessionAttachmentPaths([source], target, requestId)
    ).then((res) => {
      clearReq()
      const up = res.uploaded.find((f) => f.sourcePath === source)
      if (up) {
        updateIfCurrent(source, requestId)
        return up.path
      }
      const sk = res.skipped.find((f) => f.sourcePath === source)
      throw new Error(
        sk
          ? (describeDropSkipReason(sk.reason) ?? sk.reason)
          : res.failed.find((f) => f.sourcePath === source)?.reason || 'Upload failed.'
      )
    })
    uploads.set(source, saved)
    void saved.catch((err) => {
      clearReq()
      const store = current()
      if (store.uploads.get(key)?.get(source) === saved) {
        store.uploads.get(key)?.delete(source)
      }
      updateIfCurrent(
        source,
        requestId,
        store.paths.has(source)
          ? failedUpload(extractIpcErrorMessage(err, 'Upload failed.'), store.scope, owner)
          : undefined
      )
    })
  }
  return { ok: true as const, key, uploads, failedUpload }
}

export async function runStagedUploadsForOwner(
  current: () => StagedUploadStore,
  owner: Owner,
  paths: readonly string[]
): Promise<void> {
  const { failedNativeChatStagedUpload: failedUpload } = await loadWait()
  const fail = (reason: string) =>
    paths.forEach((p) => {
      const store = current()
      if (store.paths.has(p) && uploadStates.get(p)?.status !== 'uploading') {
        setNativeChatStagedUploadState(p, failedUpload(reason, store.scope, owner))
      }
    })
  try {
    const started = await startUploadsForOwner(current, owner, paths)
    if (!started.ok) {
      fail(started.notice)
    }
  } catch (err) {
    fail(extractIpcErrorMessage(err, 'Upload failed.'))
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
    await import('../attachments/uploads/native-chat-attachment-owner')
  const owner = resolveNativeChatRuntimeSessionAttachmentOwner(session)
  if (owner.kind !== 'runtime-session') {
    throw new Error('The chat attachment host is unavailable.')
  }
  const started = await startUploadsForOwner(current, owner, paths)
  if (!started.ok) {
    throw new Error(started.notice)
  }
  const settled = new Set<string>()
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
          ? started.failedUpload('Upload stalled', store.scope, owner)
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
    ? subscribeStagedUploadPaths(paths, (changedPath) => {
        if (ended || signal?.aborted) {
          return
        }
        const st = uploadStates.get(changedPath)
        if (st?.status === 'uploading' && st.sentBytes > (lastBytes.get(changedPath) ?? 0)) {
          lastBytes.set(changedPath, st.sentBytes)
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
        if (!ended && !signal?.aborted) {
          controls?.onProgress?.()
        }
        return [p, remote] as const
      })
    )
    const entries = await (signal
      ? new Promise<readonly (readonly [string, string])[]>((resolve, reject) => {
          onAbort = () => reject(abortNow())
          if (signal.aborted) {
            return onAbort()
          }
          signal.addEventListener('abort', onAbort, { once: true })
          void uploadsPromise.then(resolve, reject)
        })
      : uploadsPromise)
    const uploaded = new Map(entries)
    return {
      ...input,
      text: nativeChatTextAttachmentParts(input.text, true, (p) => uploaded.has(p))
        .map((part) =>
          part.path ? formatNativeChatFileReference(uploaded.get(part.path)!) : part.text
        )
        .join(''),
      attachments: input.attachments?.map((img) => ({
        ...img,
        path: uploaded.get(img.path) ?? img.path
      }))
    }
  } finally {
    ended = true
    unsubscribe()
    void (onAbort && signal?.removeEventListener('abort', onAbort))
  }
}
