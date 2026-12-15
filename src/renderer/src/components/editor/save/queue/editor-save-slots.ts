import {
  EditorSaveDiscardedError,
  type EditorDiscardGeneration
} from '../flush/editor-discard-epoch'
import type { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { RuntimeWriteGuard } from '@/runtime/rpc/calls/runtime-rpc-call'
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
  beforeWrite?: RuntimeWriteGuard
  /** Dirty when asked: finding the tab clean later means its edits were saved or dropped. */
  requestedDirty: boolean
  /** Preserve the saving view's kind if a different view takes over. */
  requestedFromCodeView: boolean
  /** The record the request was queued under; `discardGeneration` fences its pending work. */
  recordId: string
  /** A discard since the request voids it, whatever the trigger. */
  discardGeneration: EditorDiscardGeneration
}

type SaveSlot = {
  running: Promise<void>
  queued?: {
    request: EditorSaveRequest
    promise: Promise<EditorSaveResult>
    guards: RuntimeWriteGuard[]
  }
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

  const schedule = (key: string, incoming: EditorSaveRequest): Promise<EditorSaveResult> => {
    const slot = slots.get(key)
    if (slot?.queued && slot.queued.request.discardGeneration === incoming.discardGeneration) {
      // Queued saves read live text, so subsequent requests can join the same write.
      const { request, guards } = slot.queued
      const { beforeWrite, ...intent } = incoming
      if (beforeWrite) {
        guards.push(beforeWrite)
      }
      request.fallbackContent = incoming.fallbackContent
      request.requestedDirty ||= incoming.requestedDirty
      if (TRIGGER_RANK[incoming.trigger] >= TRIGGER_RANK[request.trigger]) {
        Object.assign(request, intent, { requestedDirty: request.requestedDirty })
      }
      return slot.queued.promise
    }
    const request = { ...incoming }
    const guards = incoming.beforeWrite ? [incoming.beforeWrite] : []
    // A new generation must not inherit a discarded request's guards or settle its callers.
    const previous = slot?.queued?.promise.then(ignore, ignore) ?? slot?.running
    const promise = (previous ?? Promise.resolve()).then(() => {
      const current = slots.get(key)
      if (current?.queued?.request === request) {
        current.running = running
        current.queued = undefined
      }
      if (guards.length) {
        request.beforeWrite = async () => {
          const approvals = await Promise.all(guards.map((guard) => guard()))
          return approvals.flatMap((ids) => ids ?? [])
        }
      }
      return run(request)
    })
    const running = promise.then(ignore, ignore)
    if (slot) {
      slot.queued = { request, promise, guards }
    } else {
      slots.set(key, { running })
    }
    void running.then(() => {
      const current = slots.get(key)
      if (current?.running === running && !current.queued) {
        slots.delete(key)
      }
    })
    return promise
  }

  const enqueue = (key: string, request: EditorSaveRequest): Promise<EditorSaveResult> => {
    const pending = schedule(key, request)
    if (!request.beforeWrite) {
      return pending
    }
    // Don't Save stays silent for ordinary callers sharing the slot.
    return pending.then((result) => {
      if (request.discardGeneration.discarded) {
        throw new EditorSaveDiscardedError()
      }
      return result
    })
  }

  const settle = async (key: string): Promise<void> => {
    const slot = slots.get(key)
    await (slot?.queued?.promise.then(ignore, ignore) ?? slot?.running)
  }

  return { enqueue, settle, clear: () => slots.clear() }
}
