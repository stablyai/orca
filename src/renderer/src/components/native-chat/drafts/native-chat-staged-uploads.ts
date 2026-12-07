import { useCallback, useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { AgentSessionAttachmentUploadProgressEvent } from '../../../../../shared/agent-session/agent-session-attachments'
import { formatNativeChatFileReference } from '../../../../../shared/native-chat/input/composer/agent-image-paste'
import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { describeDropSkipReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { runWithUploadSlot } from './native-chat-staged-upload-queue'

type Owner = NativeChatRuntimeSessionAttachmentOwner
export type NativeChatStagedUploadState =
  | { status: 'uploading'; sentBytes: number; totalBytes: number; requestId: string }
  | { status: 'failed'; reason: string; scope: string; owner: Owner }

export type StagedUploadStore = {
  paths: Set<string>
  uploads: Map<string, Map<string, Promise<string>>>
  activeRequests: Map<string, Set<string>>
}

const uploadStates = new Map<string, NativeChatStagedUploadState>()
const listenersByPath = new Map<string, Set<() => void>>()
let progressSubscribed = false
let retryHandler: ((s: string, o: Owner, p: string) => void) | null = null

export const setNativeChatStagedUploadRetryHandler = (h: NonNullable<typeof retryHandler>) => {
  retryHandler = h
}
export const getNativeChatStagedUploadState = (p: string) => uploadStates.get(p)
export function setNativeChatStagedUploadState(p: string, next?: NativeChatStagedUploadState) {
  if (next) {
    uploadStates.set(p, next)
  } else {
    uploadStates.delete(p)
  }
  listenersByPath.get(p)?.forEach((l) => l())
}

const updateIfCurrent = (
  p: string,
  requestId: string,
  next?: NativeChatStagedUploadState
): void => {
  const cur = uploadStates.get(p)
  if (cur?.status === 'uploading' && cur.requestId === requestId) {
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

export function useNativeChatStagedUploadState(
  path?: string
): NativeChatStagedUploadState | undefined {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!path) {
        return () => {}
      }
      const set = listenersByPath.get(path) ?? new Set<() => void>()
      listenersByPath.set(path, set)
      set.add(listener)
      return () => {
        set.delete(listener)
        if (!set.size) {
          listenersByPath.delete(path)
        }
      }
    },
    [path]
  )
  const snap = useCallback(() => (path ? uploadStates.get(path) : undefined), [path])
  return useSyncExternalStore(subscribe, snap, () => undefined)
}

export const retryNativeChatStagedUpload = (p: string): void => {
  const st = uploadStates.get(p)
  if (st?.status === 'failed') {
    retryHandler?.(st.scope, st.owner, p)
  }
}

export const uploadProgressPercent = (st?: NativeChatStagedUploadState) =>
  st?.status !== 'uploading'
    ? undefined
    : st.totalBytes > 0
      ? Math.min(100, Math.round((st.sentBytes / st.totalBytes) * 100))
      : 0

async function startUploadsForOwner(
  current: () => StagedUploadStore,
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  paths: readonly string[]
): Promise<{ ok: true; uploads: Map<string, Promise<string>> } | { ok: false; notice: string }> {
  const uploader = await import('../attachments/uploads/native-chat-session-attachment-upload')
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
  for (const source of paths.filter((p) => !uploads.has(p))) {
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
      if (!a?.size) {
        current().activeRequests.delete(source)
      }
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
          ? {
              status: 'failed',
              reason: extractIpcErrorMessage(err, 'Upload failed.'),
              scope,
              owner
            }
          : undefined
      )
    })
  }
  return { ok: true, uploads }
}

export async function runStagedUploadsForOwner(
  current: () => StagedUploadStore,
  scope: string,
  owner: Owner,
  paths: readonly string[]
): Promise<void> {
  const active = paths.filter((p) => current().paths.has(p))
  if (!active.length) {
    return
  }
  const fail = (reason: string) =>
    active.forEach((p) => {
      if (current().paths.has(p)) {
        setNativeChatStagedUploadState(p, { status: 'failed', reason, scope, owner })
      }
    })
  try {
    const started = await startUploadsForOwner(current, scope, owner, active)
    if (!started.ok) {
      fail(started.notice)
    }
  } catch (err) {
    fail(extractIpcErrorMessage(err, 'Upload failed.'))
  }
}

export async function prepareStagedInputUploads<
  T extends {
    text: string
    attachments?: readonly { path: string; connectionId?: string | null }[]
  }
>(
  current: () => StagedUploadStore,
  scope: string,
  input: T,
  paths: readonly string[],
  session: { sessionId: string; runtimeEnvironmentId: string }
): Promise<T> {
  const { resolveNativeChatRuntimeSessionAttachmentOwner } =
    await import('../attachments/uploads/native-chat-attachment-owner')
  const owner = resolveNativeChatRuntimeSessionAttachmentOwner(session)
  const started =
    owner.kind === 'runtime-session'
      ? await startUploadsForOwner(current, scope, owner, paths)
      : { ok: false as const, notice: 'The chat attachment host is unavailable.' }
  if (!started.ok) {
    throw new Error(started.notice)
  }
  const uploaded = new Map(
    await Promise.all(paths.map(async (p) => [p, await started.uploads.get(p)!] as const))
  )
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
}
