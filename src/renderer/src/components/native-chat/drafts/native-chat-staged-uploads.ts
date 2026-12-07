import { useSyncExternalStore } from 'react'
import { createNonSecureContextUuid as createUuidV4 } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  isAgentSessionAttachmentStorePath,
  type AgentSessionAttachmentUploadProgressEvent,
  type AgentSessionAttachmentUploadTarget
} from '../../../../../shared/agent-session/agent-session-attachments'
import { formatNativeChatFileReference } from '../../../../../shared/native-chat/input/composer/agent-image-paste'
import {
  isAbsoluteChatPath,
  nativeChatTextAttachmentParts
} from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { describeDropSkipReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { useAppStore } from '@/store/index'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'

export type NativeChatStagedUploadState =
  | { status: 'uploading'; sentBytes: number; totalBytes: number; requestId: string }
  | {
      status: 'failed'
      reason: string
      scope: string
      owner: NativeChatRuntimeSessionAttachmentOwner
    }

export type StagedUploadStore = {
  paths: Set<string>
  uploads: Map<string, Map<string, Promise<string>>>
  activeRequests: Map<string, Set<string>>
}

const uploadStates = new Map<string, NativeChatStagedUploadState>()
const listenersByPath = new Map<string, Set<() => void>>()
let progressSubscribed = false
let retryHandler:
  | ((scope: string, owner: NativeChatRuntimeSessionAttachmentOwner, path: string) => void)
  | null = null

export const setNativeChatStagedUploadRetryHandler = (
  handler: NonNullable<typeof retryHandler>
): void => {
  retryHandler = handler
}
export const getNativeChatStagedUploadState = (path: string) => uploadStates.get(path)

export function setNativeChatStagedUploadState(
  path: string,
  next: NativeChatStagedUploadState | undefined
): void {
  if (next) {
    uploadStates.set(path, next)
  } else {
    uploadStates.delete(path)
  }
  listenersByPath.get(path)?.forEach((listener) => listener())
}

function ensureProgressSubscription(): void {
  const subscribe =
    typeof window === 'undefined'
      ? undefined
      : window.api?.fs?.onAgentSessionAttachmentUploadProgress
  if (progressSubscribed || typeof subscribe !== 'function') {
    return
  }
  progressSubscribed = true
  subscribe((event: AgentSessionAttachmentUploadProgressEvent) => {
    const cur = uploadStates.get(event.sourcePath)
    if (
      cur?.status === 'uploading' &&
      cur.requestId === event.requestId &&
      (cur.sentBytes !== event.sentBytes || cur.totalBytes !== event.totalBytes)
    ) {
      setNativeChatStagedUploadState(event.sourcePath, {
        status: 'uploading',
        sentBytes: event.sentBytes,
        totalBytes: event.totalBytes,
        requestId: event.requestId
      })
    }
  })
}

export function useNativeChatStagedUploadState(
  path: string | undefined
): NativeChatStagedUploadState | undefined {
  return useSyncExternalStore(
    (listener) => {
      if (!path) {
        return () => {}
      }
      const listeners = listenersByPath.get(path) ?? new Set<() => void>()
      listenersByPath.set(path, listeners)
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          listenersByPath.delete(path)
        }
      }
    },
    () => (path ? uploadStates.get(path) : undefined),
    () => undefined
  )
}

export function retryNativeChatStagedUpload(sourcePath: string): void {
  const state = uploadStates.get(sourcePath)
  if (state?.status === 'failed') {
    retryHandler?.(state.scope, state.owner, sourcePath)
  }
}

export const uploadProgressPercent = (state?: NativeChatStagedUploadState): number | undefined =>
  state?.status !== 'uploading'
    ? undefined
    : state.totalBytes > 0
      ? Math.min(100, Math.round((state.sentBytes / state.totalBytes) * 100))
      : 0

function isInsideWorktree(filePath: string, worktreeId?: string): boolean {
  const root = worktreeId
    ? Object.values(useAppStore.getState().worktreesByRepo)
        .flat()
        .find((w) => w.id === worktreeId)?.path
    : undefined
  const dir = root?.replace(/\\/g, '/').replace(/\/+$/, '') ?? ''
  return Boolean(dir && `${filePath.replace(/\\/g, '/')}/`.startsWith(`${dir}/`))
}

/** Candidate client-local paths left in a remote draft after a reload (not in the host store or worktree). */
export function unstagedRemoteClientPaths(
  input: { text: string; attachments?: readonly { path: string; connectionId?: string | null }[] },
  worktreeId?: string
): string[] {
  const isCandidate = (path: string): boolean =>
    isAbsoluteChatPath(path) &&
    !isAgentSessionAttachmentStorePath(path) &&
    !isInsideWorktree(path, worktreeId)
  return [
    ...new Set([
      ...(input.attachments ?? [])
        .filter((image) => image.path && !image.connectionId && isCandidate(image.path))
        .map((image) => image.path),
      ...nativeChatTextAttachmentParts(input.text, true, isCandidate).flatMap((part) =>
        part.path ? [part.path] : []
      )
    ])
  ]
}

export async function existingClientPaths(paths: readonly string[]): Promise<string[]> {
  const pathExists = typeof window === 'undefined' ? undefined : window.api?.fs?.pathExists
  if (!paths.length || !pathExists) {
    return []
  }
  const checked = await Promise.all(
    paths.map(async (filePath) =>
      (await pathExists({ filePath }).catch(() => false)) ? filePath : null
    )
  )
  return checked.filter((path): path is string => path !== null)
}

async function prepareUploadSession(owner: NativeChatRuntimeSessionAttachmentOwner) {
  const uploader = await import('../attachments/uploads/native-chat-session-attachment-upload')
  return {
    prepared: await uploader.prepareNativeChatSessionAttachmentUpload(owner),
    uploadPaths: uploader.uploadNativeChatSessionAttachmentPaths
  }
}

function startUploadsForTarget(
  current: () => StagedUploadStore,
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  target: AgentSessionAttachmentUploadTarget,
  paths: readonly string[],
  uploadPaths: Awaited<ReturnType<typeof prepareUploadSession>>['uploadPaths']
): Map<string, Promise<string>> {
  ensureProgressSubscription()
  const ownerFiles = current()
  const key = JSON.stringify(target)
  const uploads = ownerFiles.uploads.get(key) ?? new Map<string, Promise<string>>()
  ownerFiles.uploads.set(key, uploads)
  for (const source of paths.filter((path) => !uploads.has(path))) {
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
    const clearRequest = (): void => {
      const active = current().activeRequests.get(source)
      active?.delete(requestId)
      if (active?.size === 0) {
        current().activeRequests.delete(source)
      }
    }
    const saved = uploadPaths([source], target, requestId).then((result) => {
      clearRequest()
      const uploaded = result.uploaded.find((file) => file.sourcePath === source)
      if (uploaded) {
        const state = uploadStates.get(source)
        if (state?.status === 'uploading' && state.requestId === requestId) {
          setNativeChatStagedUploadState(source, undefined)
        }
        return uploaded.path
      }
      const skipped = result.skipped.find((file) => file.sourcePath === source)
      const reason = skipped
        ? (describeDropSkipReason(skipped.reason) ?? skipped.reason)
        : result.failed.find((file) => file.sourcePath === source)?.reason ||
          'Some attachments could not be uploaded.'
      throw new Error(reason)
    })
    uploads.set(source, saved)
    void saved.catch((error) => {
      clearRequest()
      const store = current()
      if (store.uploads.get(key)?.get(source) === saved) {
        store.uploads.get(key)?.delete(source)
      }
      const state = uploadStates.get(source)
      if (state?.status === 'uploading' && state.requestId === requestId) {
        setNativeChatStagedUploadState(
          source,
          store.paths.has(source)
            ? {
                status: 'failed',
                reason: extractIpcErrorMessage(error, 'Upload failed.'),
                scope,
                owner
              }
            : undefined
        )
      }
    })
  }
  return uploads
}

export async function runStagedUploadsForOwner(
  current: () => StagedUploadStore,
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  paths: readonly string[]
): Promise<void> {
  const markFailed = (reason: string): void => {
    for (const path of paths) {
      if (current().paths.has(path)) {
        setNativeChatStagedUploadState(path, { status: 'failed', reason, scope, owner })
      }
    }
  }
  try {
    const { prepared, uploadPaths } = await prepareUploadSession(owner)
    const active = paths.filter((path) => current().paths.has(path))
    if (!active.length) {
      return
    }
    if (!prepared.ok) {
      markFailed(prepared.notice)
    } else {
      startUploadsForTarget(current, scope, owner, prepared.target, active, uploadPaths)
    }
  } catch (error) {
    markFailed(extractIpcErrorMessage(error, 'Upload failed.'))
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
  if (owner.kind !== 'runtime-session') {
    throw new Error('The chat attachment host is unavailable.')
  }
  const { prepared, uploadPaths } = await prepareUploadSession(owner)
  if (!prepared.ok) {
    throw new Error(prepared.notice)
  }
  const uploads = startUploadsForTarget(current, scope, owner, prepared.target, paths, uploadPaths)
  const uploaded = new Map(
    await Promise.all(paths.map(async (path) => [path, await uploads.get(path)!] as const))
  )
  const text = nativeChatTextAttachmentParts(input.text, true, (path) => uploaded.has(path))
    .map((part) =>
      part.path ? formatNativeChatFileReference(uploaded.get(part.path)!) : part.text
    )
    .join('')
  return {
    ...input,
    text,
    attachments: input.attachments?.map((image) => ({
      ...image,
      path: uploaded.get(image.path) ?? image.path
    }))
  }
}
