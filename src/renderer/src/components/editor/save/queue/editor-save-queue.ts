import { fileMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import type { AppStoreApi, EditorSaveQueue } from './editor-save-queue-contract'
import {
  clearScheduledEditorAutoSave,
  createEditorAutoSaveScan
} from '../../autosave/editor-autosave-scan'

import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  isAutosaveSuspendedForFile,
  ORCA_EDITOR_FILE_SAVED_EVENT,
  type EditorFileSavedDetail
} from '@/lib/editor/autosave/editor-autosave'
import {
  beginInFlightEditorSave,
  flushEditorViewsForSave,
  hasEditorFrameFlush,
  hasPendingEditorBufferChange
} from '@/store/slices/editor/buffers/editor-pending-flush'
import { createAutoSaveHolds } from '../../autosave/editor-autosave-holds'
import { editorPhysicalFileKey } from '@/lib/editor/autosave/editor-physical-file-key'
import {
  editorBufferIdOfView,
  editorBufferSiblingViewIds
} from '@/store/slices/editor/buffers/editor-buffer-views'
import {
  clearSelfWrite,
  recordSelfWrite,
  SELF_WRITE_REMOTE_TTL_MS
} from '@/lib/editor/external-changes/editor-self-write-registry'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import {
  markEditorSaveRefusal,
  settleEditorRecordAfterWrite,
  setModelExternalMutation,
  waitForModelBaselineRestamps
} from './editor-save-rebaseline'
import type { FileWriteResult } from '#shared/file-write/file-write-disk-precondition'
import {
  editorSavePrecondition,
  editorSaveGrant,
  hasUnreadableText,
  isEditorSaveOwnerChangedError,
  observeRemoteEditorSaveOutcome,
  writeEditorSave,
  type EditorSaveOperation,
  type EditorSaveResult,
  type EditorSaveTrigger
} from './editor-save-disk-precondition'
import { reloadOtherViewsAfterSave } from '@/components/editor/external-changes/reload-from-disk/editor-reload-tab-state'
import { editorSaveTransform } from '../transforms/editor-save-transform-pipeline'
import { withEditorFileWriteLock } from './editor-file-write-lock'
import {
  liveEditorSaveWriter,
  sameEditorSaveResource,
  captureEditorSaveRequest
} from './editor-save-writer-view'
import { createEditorSaveSlots, type EditorSaveRequest } from './editor-save-slots'
import { EditorSaveDiscardedError } from '../flush/editor-discard-epoch'
import { isEditDroppedOnClose } from '@/store/slices/editor/closing/edits-dropped-on-close'
import { hasEditorBytesDraft, saveEditorBytesDraft } from '../bytes/editor-bytes-documents'
import { insertFinalNewlineBeforeSave } from '../transforms/editor-final-newline'
import { isActiveMoveSourcePath } from '@/lib/editor/file-operations/editor-path-move-inflight'
import { RuntimeConnectionChangedError } from '@/runtime/files/mutations/runtime-file-mutation-rpc'

function startSaveTransform(
  store: AppStoreApi,
  liveFile: OpenFile,
  request: EditorSaveRequest,
  buffered: string,
  operation: EditorSaveOperation,
  onProvenRuntime: (id: string) => void
): Promise<string | null> | null {
  const p = editorSaveTransform(store, liveFile, request, buffered, operation, onProvenRuntime)
  return p
    ? p.catch((e) => (e instanceof EditorSaveDiscardedError ? null : Promise.reject(e)))
    : null
}

function isMissingAutosaveDraft(
  store: AppStoreApi,
  fileId: string,
  trigger: EditorSaveTrigger
): boolean {
  return (
    trigger === 'autosave' &&
    store.getState().editorDrafts[fileId] === undefined &&
    !hasEditorBytesDraft(fileId)
  )
}

function finalizeSaveContext(
  operation: EditorSaveOperation,
  revalidate: boolean,
  provenRuntimeId: string | undefined
) {
  if (revalidate) {
    operation.assertAuthorityCurrent(provenRuntimeId)
  }
  const ctx = operation.mutationContext()
  return provenRuntimeId ? { ...ctx, expectedEnvironmentRuntimeId: provenRuntimeId } : ctx
}

function makeWrittenRecorder(
  operation: EditorSaveOperation,
  beforeConnectionGeneration: number | null,
  discarded: () => boolean
): () => void {
  return () =>
    observeRemoteEditorSaveOutcome({
      kind: 'written',
      operation,
      beforeConnectionGeneration,
      discarded: discarded()
    })
}

function handleFailedSaveInvocation(request: EditorSaveRequest): EditorSaveResult {
  if ('operation' in request.invocation) {
    return 'failed'
  }
  const { error } = request.invocation
  if (isEditorSaveOwnerChangedError(error)) {
    observeRemoteEditorSaveOutcome({ kind: 'error', error, isRemote: request.requestedRemote })
  }
  if (request.trigger === 'autosave') {
    return 'failed'
  }
  throw error
}

function makeAssertWriterCurrent(
  store: AppStoreApi,
  operation: EditorSaveOperation,
  fileId: string,
  recordViewIds: readonly string[],
  trigger: EditorSaveTrigger,
  formatRuntimeId: string | undefined
): (provenRuntimeId?: string) => OpenFile {
  return (provenRuntimeId?: string) => {
    if (formatRuntimeId !== undefined && provenRuntimeId !== formatRuntimeId) {
      throw new RuntimeConnectionChangedError()
    }
    operation.assertAuthorityCurrent(provenRuntimeId ?? formatRuntimeId)
    const current = liveEditorSaveWriter(
      store.getState(),
      fileId,
      recordViewIds,
      trigger,
      operation.file
    )
    if (!current) {
      throw new Error('This file is no longer open for saving.')
    }
    return current
  }
}

// Keep debounce and settle coordination with the queue to prevent competing saves.
export function createEditorSaveQueue(store: AppStoreApi): EditorSaveQueue {
  const autoSaveTimers = new Map<string, number>()
  const autoSaveScheduledContent = new Map<string, string>()
  let disposed = false

  const recordKeyOf = (fileId: string): string => editorBufferIdOfView(store.getState(), fileId)

  const clearScheduledAutoSave = (key: string): void =>
    clearScheduledEditorAutoSave(autoSaveTimers, autoSaveScheduledContent, key)

  const holds = createAutoSaveHolds(store.getState, () => syncAutoSave())

  const writeSave = async (
    writerId: string,
    writerViewIds: readonly string[],
    request: EditorSaveRequest
  ): Promise<EditorSaveResult> => {
    const { trigger, requestedFromCodeView } = request
    if (!('operation' in request.invocation)) {
      throw request.invocation.error
    }
    let { operation } = request.invocation
    const { access } = request.invocation
    const state = store.getState()
    // A writer closed during the lock wait can leave siblings holding the record’s text.
    const liveFile = liveEditorSaveWriter(state, writerId, writerViewIds, trigger, operation.file)
    if (!liveFile) {
      return 'failed'
    }
    const fileId = liveFile.id
    // Track views across mid-write closure and record rekeys, which retain views but change IDs.
    const recordViewIds = [fileId, ...editorBufferSiblingViewIds(state, fileId)]
    // Read-only artifact tabs must never write agent-owned files.
    if (liveFile.readOnly === true) {
      return 'failed'
    }

    if (liveFile.pendingOwnerMigration === true) {
      if (trigger === 'autosave') {
        return 'failed'
      }
      throw new Error('This file is still restoring its workspace owner. Try saving again.')
    }

    const memberReason = fileMemberReason(state, liveFile)
    if (memberReason && trigger !== 'autosave') {
      throw new Error(memberReason)
    }

    // Explicit saves bypass autosave suspension but remain guarded; only Overwrite grants conflict consent.
    if (
      trigger === 'autosave' &&
      (isAutosaveSuspendedForFile(liveFile, state) || holds.isHeld(state, liveFile))
    ) {
      return 'failed'
    }

    const nothingToWrite = trigger === 'autosave' ? 'failed' : 'written'
    // Check the queued record’s generation before flushing discarded text; rejoined views may now have a different generation.
    const discarded = (): boolean =>
      request.discardGeneration.discarded ||
      (trigger === 'autosave' && isEditDroppedOnClose(fileId))
    if (discarded()) {
      return nothingToWrite
    }
    // Read before the flush: a frame view that unmounts during it answers true and unregisters.
    const framed = hasEditorFrameFlush(store.getState(), fileId)
    if (!(await flushEditorViewsForSave(store.getState, fileId, trigger === 'autosave'))) {
      return discarded() ? nothingToWrite : 'failed'
    }
    // Earlier saves or reloads can leave a queued dirty request with nothing to write.
    const isDirty = store.getState().openFiles.find((file) => file.id === fileId)?.isDirty === true
    const overwrites = trigger === 'overwrite' || trigger === 'overwrite-convert'
    if (!isDirty && request.requestedDirty && !overwrites) {
      return nothingToWrite
    }
    // Why: a frame view hands its edits over in the flush above; '' is the Save shortcut's stand-in for text it does not have, so without a hand-over there is nothing to write.
    if (
      framed &&
      isDirty &&
      request.fallbackContent === '' &&
      store.getState().editorDrafts[fileId] === undefined &&
      !hasEditorBytesDraft(fileId)
    ) {
      return nothingToWrite
    }
    // Why: a pending-only autosave (e.g. open CSV cell) must never write an empty fallback if staging skipped or failed.
    if (isMissingAutosaveDraft(store, fileId, trigger)) {
      return 'failed'
    }
    const buffered = store.getState().editorDrafts[fileId] ?? request.fallbackContent
    if (
      trigger === 'autosave' &&
      autoSaveScheduledContent.get(request.recordId) === `draft:${buffered}`
    ) {
      clearScheduledAutoSave(request.recordId)
    }
    // Asked before the save transforms, so Cancel leaves the draft as it was.
    if (trigger === 'overwrite' && hasUnreadableText(buffered) && !hasEditorBytesDraft(fileId)) {
      return 'not-utf8'
    }
    const forked = trigger !== 'autosave'
    if (forked) {
      operation = operation.forkForSave()
    }
    const beforeConnectionGeneration = operation.activeConnectionGeneration()
    let formatProvenRuntimeId: string | undefined
    const inFlightSave = beginInFlightEditorSave(request.recordId, buffered)
    let contentToSave = buffered
    let writeResult: FileWriteResult
    let recordWritten: () => void
    try {
      const pendingTransform = startSaveTransform(
        store,
        liveFile,
        request,
        buffered,
        operation,
        (id) => (formatProvenRuntimeId = id)
      )
      const transformedContent = pendingTransform ? await pendingTransform : buffered
      if (transformedContent === null) {
        return nothingToWrite
      }
      if (
        trigger === 'autosave' &&
        hasPendingEditorBufferChange(store.getState(), fileId) &&
        liveFile.lastKnownDiskSignature === getDiskBaselineSignature(transformedContent)
      ) {
        return 'failed'
      }
      const fileContext = finalizeSaveContext(
        operation,
        !forked || pendingTransform !== null,
        formatProvenRuntimeId
      )
      const connectionId = fileContext.connectionId
      const assertWriterCurrent = makeAssertWriterCurrent(
        store,
        operation,
        fileId,
        recordViewIds,
        trigger,
        formatProvenRuntimeId
      )
      recordWritten = makeWrittenRecorder(operation, beforeConnectionGeneration, discarded)
      if (hasEditorBytesDraft(fileId)) {
        const bytesResult = await saveEditorBytesDraft(
          store.getState,
          liveFile,
          fileContext,
          trigger,
          discarded,
          assertWriterCurrent
        )
        if (bytesResult === 'written') {
          recordWritten()
        }
        return bytesResult
      }
      const precondition = editorSavePrecondition(liveFile, trigger)
      if (precondition.kind === 'blocked') {
        setModelExternalMutation(store.getState(), fileId, 'changed')
        return 'blocked-stale'
      }
      contentToSave = transformedContent
      if (store.getState().settings?.editorInsertFinalNewline === true && requestedFromCodeView) {
        if (discarded()) {
          return nothingToWrite
        }
        contentToSave = insertFinalNewlineBeforeSave(
          store.getState(),
          assertWriterCurrent(formatProvenRuntimeId),
          transformedContent,
          buffered
        )
      }
      inFlightSave.update(contentToSave)
      // Stamp before writing so watcher echoes cannot reload the editor’s own save.
      recordSelfWrite(
        liveFile.filePath,
        contentToSave,
        liveFile.runtimeEnvironmentId,
        connectionId || liveFile.runtimeEnvironmentId?.trim() ? SELF_WRITE_REMOTE_TTL_MS : undefined
      )
      try {
        writeResult = await writeEditorSave(
          fileContext,
          liveFile.filePath,
          contentToSave,
          access,
          precondition,
          // Remote host checks await; a discard during them must still prevent the write.
          (provenRuntimeId) => {
            assertWriterCurrent(provenRuntimeId)
            if (discarded()) {
              throw new EditorSaveDiscardedError()
            }
          },
          editorSaveGrant(liveFile, fileContext, () => store.getState())
        )
      } catch (error) {
        // Clear failed-write stamps so they cannot suppress real external changes.
        clearSelfWrite(liveFile.filePath, liveFile.runtimeEnvironmentId)
        if (error instanceof EditorSaveDiscardedError) {
          return nothingToWrite
        }
        throw error
      }
    } finally {
      inFlightSave.finish()
    }
    if (!writeResult.ok) {
      clearSelfWrite(liveFile.filePath, liveFile.runtimeEnvironmentId)
      // Explicit saves request conversion rather than suspending autosave.
      if (
        writeResult.diskConflict === 'not-utf8' &&
        (trigger === 'user' || trigger === 'stage' || trigger === 'overwrite')
      ) {
        return 'not-utf8'
      }
      const current = store.getState()
      const entitled = current.openFiles.find(
        (file) =>
          recordViewIds.includes(file.id) && sameEditorSaveResource(current, operation.file, file)
      )
      if (entitled) {
        markEditorSaveRefusal(current, entitled, writeResult.diskConflict)
      }
      return writeResult.diskConflict === 'not-utf8' ? 'failed' : 'blocked-stale'
    }

    recordWritten()
    if (writeResult.unchanged) {
      clearSelfWrite(liveFile.filePath, liveFile.runtimeEnvironmentId)
    }
    const settledViewIds = settleEditorRecordAfterWrite(
      store,
      recordViewIds,
      operation.file,
      contentToSave,
      discarded()
    )
    reloadOtherViewsAfterSave(liveFile, settledViewIds, {
      content: contentToSave,
      context: operation.context
    })
    if (settledViewIds.length === 0) {
      return 'written'
    }
    window.dispatchEvent(
      new CustomEvent<EditorFileSavedDetail>(ORCA_EDITOR_FILE_SAVED_EVENT, {
        detail: {
          fileId: settledViewIds.includes(fileId) ? fileId : settledViewIds[0],
          content: contentToSave,
          recordViewIds: settledViewIds
        }
      })
    )
    return 'written'
  }

  const slots = createEditorSaveSlots(async (request) => {
    if (!('operation' in request.invocation)) {
      return handleFailedSaveInvocation(request)
    }
    const { operation } = request.invocation
    // A queued save outlives its asking view while sibling views retain the record.
    const askedView = (): OpenFile | null =>
      liveEditorSaveWriter(
        store.getState(),
        request.fileId,
        request.viewIds,
        request.trigger,
        operation.file
      )
    const asked = askedView()
    if (asked) {
      await waitForModelBaselineRestamps(store.getState(), asked)
    }
    const view = askedView()
    if (!view) {
      return 'failed'
    }
    const viewIds = editorBufferSiblingViewIds(store.getState(), view.id)
    // Serialize edit, unstaged-diff and combined-diff writes to the same physical file.
    return withEditorFileWriteLock(
      editorPhysicalFileKey(store.getState(), view, view.filePath),
      () =>
        writeSave(view.id, viewIds, request).catch((error) => {
          observeRemoteEditorSaveOutcome({
            kind: 'error',
            error,
            isRemote: operation.context.target.kind === 'environment'
          })
          throw error
        })
    )
  })

  const captureRequest = (
    file: OpenFile,
    fallbackContent: string,
    trigger: EditorSaveTrigger
  ): EditorSaveRequest => captureEditorSaveRequest(store, file, fallbackContent, trigger)
  const enqueueSave = (request: EditorSaveRequest): Promise<EditorSaveResult> => {
    clearScheduledAutoSave(request.recordId)
    return slots.enqueue(request.recordId, request)
  }
  const queueSave: EditorSaveQueue['queueSave'] = (file, content, trigger = 'user') =>
    // A rename moves the file before main rekeys the tab; a save in between would recreate the old path, so keep the views' edits and let the next Save follow the rename.
    isActiveMoveSourcePath(file.worktreeId, file.runtimeEnvironmentId, file.filePath)
      ? flushEditorViewsForSave(store.getState, file.id).then(() => 'failed' as const)
      : enqueueSave(captureRequest(file, content, trigger))

  const settleFileSaves = async (fileId: string, flush = true): Promise<void> => {
    // Flush debounced rich-text serialization before dropping its timer.
    if (flush) {
      await flushEditorViewsForSave(store.getState, fileId)
    }
    const key = recordKeyOf(fileId)
    clearScheduledAutoSave(key)
    await slots.settle(key)
  }

  const syncAutoSave = createEditorAutoSaveScan(
    store,
    holds,
    autoSaveTimers,
    autoSaveScheduledContent,
    clearScheduledAutoSave,
    captureRequest,
    enqueueSave,
    () => disposed
  )

  const dispose = (): void => {
    disposed = true
    for (const timerId of autoSaveTimers.values()) {
      window.clearTimeout(timerId)
    }
    autoSaveTimers.clear()
    autoSaveScheduledContent.clear()
    slots.clear()
    holds.dispose()
  }

  return { queueSave, settleFileSaves, holdAutoSave: holds.hold, syncAutoSave, dispose }
}
