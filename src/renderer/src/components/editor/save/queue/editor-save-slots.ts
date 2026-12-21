import {
  captureEditorDiscardGeneration,
  type EditorDiscardGeneration
} from '../flush/editor-discard-epoch'
import type { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { LocalFileAccess } from '../../../../../../shared/file-access/local-file-access'
import type { EditorSaveResult, EditorSaveTrigger } from './editor-save-disk-precondition'

export type EditorSaveAcquisition =
  | {
      operation: ReturnType<typeof acquireEditorFileOperation>
      access: LocalFileAccess | undefined
    }
  | { error: unknown }

export type EditorSaveRequest = {
  invocation: EditorSaveAcquisition
  viewIds: readonly string[]
  fileId: string
  fallbackContent: string
  trigger: EditorSaveTrigger
  /** Dirty when asked: finding the tab clean later means its edits were saved or dropped. */
  requestedDirty: boolean
  /** Preserve the saving view's kind if a different view takes over. */
  requestedFromCodeView: boolean
  /** The record the request was queued under; `discardGeneration` fences its pending work. */
  recordId: string
  /** A discard since the request voids it, whatever the trigger. */
  discardGeneration: EditorDiscardGeneration
}

const pendingSaves = new WeakMap<EditorDiscardGeneration, Promise<EditorSaveResult>>()

export function hasPendingEditorSave(recordId: string): boolean {
  return pendingSaves.has(captureEditorDiscardGeneration(recordId))
}

type SaveSlot = {
  running: Promise<void>
  queued?: { request: EditorSaveRequest; promise: Promise<EditorSaveResult> }
}

const TRIGGER_RANK: Record<EditorSaveTrigger, number> = {
  autosave: 0,
  user: 1,
  restart: 1,
  convert: 2,
  overwrite: 3
}

const ignore = (): void => undefined

/** Per record: one running save, plus at most one queued save that later requests join. */
export function createEditorSaveSlots(
  run: (request: EditorSaveRequest) => Promise<EditorSaveResult>
): {
  enqueue: (key: string, request: EditorSaveRequest) => Promise<EditorSaveResult>
  /** Waits for the running and queued saves; cancels neither. */
  settle: (key: string) => Promise<void>
  clear: () => void
} {
  const slots = new Map<string, SaveSlot>()

  const enqueue = (key: string, incoming: EditorSaveRequest): Promise<EditorSaveResult> => {
    const slot = slots.get(key)
    if (slot?.queued) {
      // Queued saves read live text, so subsequent requests can join the same write.
      const { request } = slot.queued
      if (request.discardGeneration !== incoming.discardGeneration) {
        // A discard invalidates the old request; retain the new request’s generation and intent.
        Object.assign(request, incoming)
        pendingSaves.set(incoming.discardGeneration, slot.queued.promise)
        return slot.queued.promise
      }
      request.fallbackContent = incoming.fallbackContent
      request.requestedDirty ||= incoming.requestedDirty
      if (TRIGGER_RANK[incoming.trigger] >= TRIGGER_RANK[request.trigger]) {
        Object.assign(request, incoming, { requestedDirty: request.requestedDirty })
      }
      return slot.queued.promise
    }
    const request = { ...incoming }
    const promise = (slot?.running ?? Promise.resolve()).then(() => {
      const current = slots.get(key)
      if (current?.queued?.request === request) {
        current.running = running
        current.queued = undefined
      }
      return run(request)
    })
    pendingSaves.set(request.discardGeneration, promise)
    const running = promise.then(ignore, ignore)
    if (slot) {
      slot.queued = { request, promise }
    } else {
      slots.set(key, { running })
    }
    void running.then(() => {
      if (pendingSaves.get(request.discardGeneration) === promise) {
        pendingSaves.delete(request.discardGeneration)
      }
      const current = slots.get(key)
      if (current?.running === running && !current.queued) {
        slots.delete(key)
      }
    })
    return promise
  }

  const settle = async (key: string): Promise<void> => {
    const slot = slots.get(key)
    await (slot?.queued?.promise.then(ignore, ignore) ?? slot?.running)
  }

  return { enqueue, settle, clear: () => slots.clear() }
}
