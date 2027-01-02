import {
  editorBufferSiblingViewIds,
  type EditorBufferViewIndex
} from '@/store/slices/editor/buffers/editor-buffer-views'

type PendingEditorAutosave = { flush: () => void; hasChange: () => boolean }
type PendingEditor = {
  flush: () => void
  hasChange?: () => boolean
  preserve?: () => void
  autosave?: PendingEditorAutosave
  text?: () => PendingEditorText | undefined
}

/** A file's text with a view's pending input in it. `isBehind`: built on an older text than the draft. */
type PendingEditorText = { text: string; isBehind: boolean }
const pendingEditorFlushes = new Map<string, Set<PendingEditor>>()
const pendingInputListeners = new Set<() => void>()
const pendingAutosaveListeners = new Set<() => void>()
const inFlightSaveContentByRecord = new Map<string, { token: symbol; content: string }>()

/** Tracks the text currently being written for `recordId` so reverting back to the prior baseline keeps the draft. */
export function beginInFlightEditorSave(
  recordId: string,
  content: string
): { update: (nextContent: string) => void; finish: () => void } {
  const entry = { token: Symbol(), content }
  inFlightSaveContentByRecord.set(recordId, entry)
  return {
    update: (nextContent) => {
      if (inFlightSaveContentByRecord.get(recordId)?.token === entry.token) {
        entry.content = nextContent
      }
    },
    finish: () => {
      if (inFlightSaveContentByRecord.get(recordId)?.token === entry.token) {
        inFlightSaveContentByRecord.delete(recordId)
      }
    }
  }
}

export function getInFlightEditorSaveContent(recordId: string): string | undefined {
  return inFlightSaveContentByRecord.get(recordId)?.content
}

export function subscribeToPendingEditorAutosaveChanges(listener: () => void): () => void {
  pendingAutosaveListeners.add(listener)
  return () => {
    pendingAutosaveListeners.delete(listener)
  }
}

export function notifyPendingEditorAutosaveChange(): void {
  for (const listener of pendingAutosaveListeners) {
    listener()
  }
}

export function registerPendingEditorFlush(
  fileId: string,
  flush: () => void,
  hasChange?: () => boolean,
  /** Keeps pending input as draft text when the view closes and `flush` can't commit it. */
  preserve?: () => void,
  /** Non-closing flush for autosave (for example, an open CSV cell after switching apps). */
  autosave?: PendingEditorAutosave,
  /** The file's text with the pending input in it, leaving that input as it is. */
  text?: () => PendingEditorText | undefined
): () => void {
  const entry = { flush, hasChange, preserve, autosave, text }
  const entries = pendingEditorFlushes.get(fileId) ?? new Set<PendingEditor>()
  entries.add(entry)
  pendingEditorFlushes.set(fileId, entries)
  return () => {
    entries.delete(entry)
    if (!entries.size && pendingEditorFlushes.get(fileId) === entries) {
      pendingEditorFlushes.delete(fileId)
    }
    if (autosave) {
      notifyPendingEditorAutosaveChange()
    }
  }
}

/** For input that can stay in its view for long, such as an open CSV cell: call when it changes. */
export const notePendingEditorInput = (): void =>
  pendingInputListeners.forEach((listener) => listener())

export function subscribePendingEditorInput(listener: () => void): () => void {
  pendingInputListeners.add(listener)
  return () => void pendingInputListeners.delete(listener)
}

/** What each pane of the view would hand over now; empty while none holds anything back. */
export function pendingEditorTexts(viewId: string): PendingEditorText[] {
  return [...(pendingEditorFlushes.get(viewId) ?? [])].flatMap((entry) => {
    try {
      const pending = entry.text?.()
      return pending ? [pending] : []
    } catch (error) {
      console.error('[editor] reading pending edits failed', error)
      return []
    }
  })
}

/** The mounted views that can hold typed text the drafts do not have yet. */
export const delayedEditorViewIds = (): string[] => [...pendingEditorFlushes.keys()]

function pendingEntriesOf(viewIds: readonly string[]): PendingEditor[] {
  return viewIds.flatMap((viewId) => [...(pendingEditorFlushes.get(viewId) ?? [])])
}

function flushPendingEntries(entries: PendingEditor[], autosave: boolean): void {
  // Keep legacy replacement semantics while retaining each CSV pane's pending input.
  const legacy = entries.findLast((entry) => !entry.hasChange)
  for (const entry of entries) {
    if (entry.hasChange) {
      if (!autosave) {
        entry.flush()
      } else {
        entry.autosave?.flush()
      }
    } else if (entry === legacy) {
      entry.flush()
    }
  }
}

/** Flushes pending text from every view of `fileId`'s record. */
export function flushPendingEditorBuffer(
  state: EditorBufferViewIndex,
  fileId: string,
  autosave = false
): void {
  flushPendingEntries(pendingEntriesOf(editorBufferSiblingViewIds(state, fileId)), autosave)
}

export function hasPendingEditorBufferChange(
  state: EditorBufferViewIndex,
  fileId: string
): boolean {
  return pendingEntriesOf(editorBufferSiblingViewIds(state, fileId)).some((entry) =>
    entry.hasChange?.()
  )
}

export function hasAutosavePendingEditorBufferChange(
  state: EditorBufferViewIndex,
  fileId: string
): boolean {
  return pendingEntriesOf(editorBufferSiblingViewIds(state, fileId)).some((entry) =>
    entry.autosave?.hasChange()
  )
}

/** Before closing, flush all panes and shared-record views of these files only; idle panes no-op and unrelated edits continue. */
export function flushClosingEditorBuffers(
  state: EditorBufferViewIndex,
  fileIds: Iterable<string>
): void {
  const entries = new Set<PendingEditor>()
  for (const fileId of fileIds) {
    for (const entry of pendingEntriesOf(editorBufferSiblingViewIds(state, fileId))) {
      entries.add(entry)
    }
  }
  for (const entry of entries) {
    try {
      entry.flush()
    } catch (error) {
      // A failed flush must preserve input without blocking other panes from closing.
      console.error('[editor] flushing pending edits before tabs close failed', error)
      try {
        entry.preserve?.()
      } catch (preserveError) {
        console.error('[editor] preserving pending edits before tabs close failed', preserveError)
      }
    }
  }
}

/** Resolves false when the view still holds edits it could not hand to the buffer. */
type FrameFlush = () => Promise<boolean>
const frameFlushes = new Map<string, Set<FrameFlush>>()

/** For editors whose pending edits live in another frame, so flushing them is a round trip. */
export function registerEditorFrameFlush(fileId: string, flush: FrameFlush): () => void {
  const entries = frameFlushes.get(fileId) ?? new Set<FrameFlush>()
  entries.add(flush)
  frameFlushes.set(fileId, entries)
  return () => {
    entries.delete(flush)
    if (!entries.size && frameFlushes.get(fileId) === entries) {
      frameFlushes.delete(fileId)
    }
  }
}

/** Flushes every frame view of `fileId`'s record; false if any kept edits back, so a save must
 *  not write the buffer as if it were the latest. */
export async function flushEditorFrames(
  state: EditorBufferViewIndex,
  fileId: string
): Promise<boolean> {
  const flushes = frameFlushesOf(state, fileId)
  if (flushes.length === 0) {
    return true
  }
  const results = await Promise.all(flushes.map((flush) => flush().catch(() => false)))
  return results.every(Boolean)
}

/** Every view's pending edits, frames first since they land in the buffer as text edits. False
 *  when a frame kept edits back: a save must then not write the buffer as the latest. */
export async function flushEditorViewsForSave(
  getState: () => EditorBufferViewIndex,
  fileId: string,
  autosave = false
): Promise<boolean> {
  const framesFlushed = await flushEditorFrames(getState(), fileId)
  flushPendingEditorBuffer(getState(), fileId, autosave)
  return framesFlushed
}

function frameFlushesOf(state: EditorBufferViewIndex, fileId: string): FrameFlush[] {
  return editorBufferSiblingViewIds(state, fileId).flatMap((viewId) => [
    ...(frameFlushes.get(viewId) ?? [])
  ])
}

/** Whether closing `fileId` must first wait on a mounted frame view's flush. */
export function hasEditorFrameFlush(state: EditorBufferViewIndex, fileId: string): boolean {
  return frameFlushesOf(state, fileId).length > 0
}

/** Runs `run` (a close or view switch that unmounts frames) once every frame view of these files
 *  handed over its pending edits, so a dirty check sees them; synchronous when none is mounted, else
 *  `deferred` (re-check what is still open). Each flush has its own deadline, bounding the delay. */
export function runAfterEditorFramesFlush(
  state: EditorBufferViewIndex,
  fileIds: Iterable<string>,
  run: (deferred: boolean) => void
): void {
  const flushes = new Set<FrameFlush>()
  for (const fileId of fileIds) {
    for (const flush of frameFlushesOf(state, fileId)) {
      flushes.add(flush)
    }
  }
  if (flushes.size === 0) {
    run(false)
    return
  }
  void Promise.all([...flushes].map((flush) => flush().catch(() => false))).then(() => run(true))
}
