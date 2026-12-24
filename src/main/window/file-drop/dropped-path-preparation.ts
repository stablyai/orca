import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import { basename } from 'node:path'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import { isAgentInlineImagePath } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import { readImageFileSignature } from '../../filesystem/local-file-io/local-regular-file-read'
import type { AgentSessionAttachmentStore } from '../../native-chat/agent-session-attachments/agent-session-attachment-store'
import type { NativeFileDropCopyFailureReason } from '../../../shared/file-import/native-file-drop'
import {
  DRAG_TEMP_COPY_TIMEOUT_MS,
  type PrepareDroppedPathsRequest,
  type PreparedDroppedPaths
} from '../../../shared/file-import/native-file-drop-preparation'
import {
  DragTempCopyBatch,
  closeDragTempSource,
  materializeDragTempPaths,
  releaseDragTempBatch,
  type DragTempCopyItemResult,
  type DragTempCopyEnvironment
} from './dragged-temp-file-copy'
import {
  copyCheckedDragTempSource,
  isDragTempSourceChanged,
  stageCapturedDragTempBytes,
  writeCheckedDragTempSource
} from './checked-drag-temp-source'
import { mayNeedDragTempCopy } from './drag-temp-path'

export const MAX_PENDING_DRAG_TEMP_COPIES = 8

export type RendererDropLifetime = { signal: AbortSignal; dispose: () => void }
export type DroppedPathPreparationDeps = {
  platform: NodeJS.Platform
  getCopyEnvironment: () => Promise<DragTempCopyEnvironment>
  watchRenderer: () => RendererDropLifetime
  localChatAttachmentStore?: () => Promise<Pick<
    AgentSessionAttachmentStore,
    'storeFile' | 'storeWith'
  > | null>
  copyTimeoutMs?: number
}

export function createDragTempCopyLane(): { tail: Promise<void>; pending: number } {
  return { tail: Promise.resolve(), pending: 0 }
}

// Why: replacement windows share the copy queue with work already in flight.
export const windowDragTempCopyLane = createDragTempCopyLane()

export function createDroppedPathPreparationQueue(
  deps: DroppedPathPreparationDeps,
  lane = createDragTempCopyLane()
): (request: PrepareDroppedPathsRequest) => PreparedDroppedPaths | Promise<PreparedDroppedPaths> {
  return (request) => {
    if (!request.paths.some((path) => mayNeedDragTempCopy(path, deps.platform))) {
      return { paths: [...request.paths], failures: [] }
    }
    if (lane.pending >= MAX_PENDING_DRAG_TEMP_COPIES) {
      return failDroppedPathPreparation(request.paths, deps.platform, 'busy')
    }
    const lifetime = deps.watchRenderer()
    lane.pending += 1
    const prepared = lane.tail.then(() => {
      lifetime.signal.throwIfAborted()
      return copyDroppedPaths(request, lifetime.signal, deps)
    })
    lane.tail = prepared
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        lane.pending -= 1
        lifetime.dispose()
      })
    // Why: a reloaded document must stop waiting even while its request is queued.
    return rejectOnDropAbort(prepared, lifetime.signal)
  }
}

export async function prepareDroppedPaths(
  request: PrepareDroppedPathsRequest,
  env: DragTempCopyEnvironment,
  signal?: AbortSignal,
  localChatAttachmentStore?: DroppedPathPreparationDeps['localChatAttachmentStore']
): Promise<PreparedDroppedPaths> {
  // Capture within main's batch memory budget before waiting for the local chat store.
  const batch = new DragTempCopyBatch(
    request.consumer === 'local-chat' ? AGENT_SESSION_ATTACHMENT_MAX_BYTES : -1
  )
  let prepared: DragTempCopyItemResult[]
  try {
    const capture = materializeDragTempPaths(request.paths, env, signal, batch)
    prepared = await (signal ? rejectOnDropAbort(capture, signal) : capture)
    if (request.consumer === 'local-chat') {
      prepared = []
      const handoff = storeCapturedSources(batch, env, localChatAttachmentStore, signal)
      await (signal ? rejectOnDropAbort(handoff, signal) : handoff)
      prepared = request.paths.map((path) => batch.completed.get(path)!)
    }
    signal?.throwIfAborted()
    batch.completed.clear()
  } catch (error) {
    batch.completed.clear()
    await releaseDragTempBatch(batch)
    throw error
  }
  const acceptsOriginal = request.consumer === 'main-reader'
  const paths = prepared.flatMap((result) =>
    result.status === 'imported'
      ? [result.destPath]
      : result.status === 'uncopied' && acceptsOriginal
        ? [result.sourcePath]
        : []
  )
  const unprepared = prepared.flatMap((result) =>
    result.status === 'opened' ||
    result.status === 'buffered' ||
    result.status === 'imported' ||
    (result.status === 'uncopied' && acceptsOriginal)
      ? []
      : [result]
  )
  const commonReason = unprepared.every((item) => item.reason === unprepared[0]?.reason)
    ? unprepared[0]?.reason
    : undefined
  const storedChatImagePaths = [
    ...new Set(
      prepared.flatMap((result) =>
        result.status === 'imported' && result.storedChatImage ? [result.destPath] : []
      )
    )
  ]
  return {
    paths,
    failures: unprepared.length > 0 ? [copyFailure(unprepared.length, commonReason)] : [],
    ...(storedChatImagePaths.length > 0 ? { storedChatImagePaths } : {})
  }
}

async function storeCapturedSources(
  batch: DragTempCopyBatch,
  env: DragTempCopyEnvironment,
  getStore: DroppedPathPreparationDeps['localChatAttachmentStore'],
  signal?: AbortSignal
): Promise<void> {
  let pending:
    | ReturnType<NonNullable<DroppedPathPreparationDeps['localChatAttachmentStore']>>
    | undefined
  for (const [sourcePath, result] of batch.completed) {
    signal?.throwIfAborted()
    if (result.status !== 'buffered' && result.status !== 'opened') {
      continue
    }
    pending ??= getStore?.().catch(() => null) ?? Promise.resolve(null)
    // A host that never starts must not hold captured bytes or handles past the deadline.
    const store = await (signal ? rejectOnDropAbort(pending, signal) : pending)
    const stored = await storeCapturedSource(result, store, env, batch, signal)
    signal?.throwIfAborted()
    batch.completed.set(sourcePath, stored)
    if (result.status === 'opened') {
      await closeDragTempSource(batch, result.source)
    }
  }
}

async function storeCapturedSource(
  result: Extract<DragTempCopyItemResult, { status: 'buffered' | 'opened' }>,
  store: Awaited<ReturnType<NonNullable<DroppedPathPreparationDeps['localChatAttachmentStore']>>>,
  env: DragTempCopyEnvironment,
  batch: DragTempCopyBatch,
  signal?: AbortSignal
): Promise<DragTempCopyItemResult> {
  if (store) {
    try {
      let validImageSignature = false
      let destPath: string
      if (result.status === 'buffered') {
        validImageSignature = detectImageFileSignature(result.bytes) !== null
        destPath = await store.storeFile(basename(result.sourcePath), result.bytes)
      } else {
        if (isAgentInlineImagePath(result.source.name)) {
          validImageSignature = (await readImageFileSignature(result.source.handle)) !== null
          signal?.throwIfAborted()
        }
        destPath = await store.storeWith(result.source.name, (partPath) =>
          writeCheckedDragTempSource(result.source, partPath, signal)
        )
      }
      const storedChatImage = validImageSignature && isAgentInlineImagePath(destPath)
      return {
        sourcePath: result.sourcePath,
        status: 'imported',
        destPath,
        ...(storedChatImage ? { storedChatImage: true } : {})
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (isDragTempSourceChanged(error)) {
        // Why: the dropped bytes changed since the drop; a fallback copy would carry new ones.
        return { sourcePath: result.sourcePath, status: 'failed', reason: 'changed' }
      }
    }
  }
  return result.status === 'buffered'
    ? stageCapturedDragTempBytes(result.sourcePath, result.bytes, env, batch, signal)
    : copyCheckedDragTempSource(result.source, env, batch, signal)
}

function failDroppedPathPreparation(
  paths: readonly string[],
  platform: NodeJS.Platform,
  reason?: NativeFileDropCopyFailureReason
): PreparedDroppedPaths {
  const ordinary = paths.filter((path) => !mayNeedDragTempCopy(path, platform))
  const lost = paths.length - ordinary.length
  return {
    paths: ordinary,
    failures: lost > 0 ? [copyFailure(lost, reason)] : []
  }
}

async function copyDroppedPaths(
  request: PrepareDroppedPathsRequest,
  rendererSignal: AbortSignal,
  deps: DroppedPathPreparationDeps
): Promise<PreparedDroppedPaths> {
  const timeout = new AbortController()
  const timer = setTimeout(
    () => timeout.abort(new Error('Copying the dropped files took too long')),
    deps.copyTimeoutMs ?? DRAG_TEMP_COPY_TIMEOUT_MS
  )
  const signal = AbortSignal.any([rendererSignal, timeout.signal])
  try {
    return await rejectOnDropAbort(
      deps
        .getCopyEnvironment()
        .then((env) => prepareDroppedPaths(request, env, signal, deps.localChatAttachmentStore)),
      signal
    )
  } catch (error) {
    if (rendererSignal.aborted) {
      throw error
    }
    return failDroppedPathPreparation(
      request.paths,
      deps.platform,
      timeout.signal.aborted ? 'timed-out' : undefined
    )
  } finally {
    clearTimeout(timer)
  }
}

export function rejectOnDropAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    if (signal.aborted) {
      onAbort()
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }
    void work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

function copyFailure(pathCount: number, commonReason?: NativeFileDropCopyFailureReason) {
  return {
    byteLength: 0,
    pathCount,
    reason: 'temp-copy-failed' as const,
    target: 'rejected' as const,
    ...(commonReason ? { commonReason } : {})
  }
}
