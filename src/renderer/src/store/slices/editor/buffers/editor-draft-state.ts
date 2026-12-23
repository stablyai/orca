import type { EditorDraft } from '../../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { AppState } from '../../../types'
import type { EditorSet } from '../types/editor-set-get'
import { editorBufferSiblingViewIds, type EditorBufferViewIndex } from './editor-buffer-views'

export type FrameEditorDraftBaseline = {
  readonly draft: EditorDraft | null
  /** True once this window locally edited or cleared the file after receiving it (ABA guard, H5). */
  readonly locallyEdited: boolean
}

export type EditorDraftState = {
  editorDrafts: Record<string, string>
  /** Last draft baseline each open file received from main's layout frame; never persisted. */
  frameEditorDraftsByFileId: Record<string, FrameEditorDraftBaseline>
  setEditorDraft: (fileId: string, content: string) => void
  setCsvPreviewOnly: (fileId: string, enabled: boolean) => void
  clearEditorDraft: (fileId: string) => void
  clearEditorDrafts: (fileIds: string[]) => void
}

function markFrameBaselinesLocallyEdited(
  baselines: Record<string, FrameEditorDraftBaseline>,
  viewIds: readonly string[]
): Record<string, FrameEditorDraftBaseline> {
  let next = baselines
  for (const id of viewIds) {
    const existing = next[id]
    // Only mark files that actually have a frame baseline; never create orphan entries for non-frame files.
    if (!existing || existing.locallyEdited) {
      continue
    }
    next = next === baselines ? { ...next } : next
    next[id] = { draft: existing.draft, locallyEdited: true }
  }
  return next
}

/** Drops the drafts of every view sharing a record with `fileIds`. */
function clearEditorDraftsOf<
  TState extends Pick<AppState, 'editorDrafts' | 'frameEditorDraftsByFileId'> &
    EditorBufferViewIndex
>(
  s: TState,
  fileIds: readonly string[]
): TState | Partial<Pick<AppState, 'editorDrafts' | 'frameEditorDraftsByFileId'>> {
  let next = s.editorDrafts
  const touchedIds: string[] = []
  for (const fileId of fileIds) {
    for (const id of [fileId, ...editorBufferSiblingViewIds(s, fileId)]) {
      touchedIds.push(id)
      if (id in next) {
        next = next === s.editorDrafts ? { ...next } : next
        delete next[id]
      }
    }
  }
  const nextBaselines = markFrameBaselinesLocallyEdited(s.frameEditorDraftsByFileId, touchedIds)
  if (next === s.editorDrafts && nextBaselines === s.frameEditorDraftsByFileId) {
    return s
  }
  return {
    ...(next !== s.editorDrafts ? { editorDrafts: next } : {}),
    ...(nextBaselines !== s.frameEditorDraftsByFileId
      ? { frameEditorDraftsByFileId: nextBaselines }
      : {})
  }
}

export function hasUnsavedEditorDraft(
  state: Pick<AppState, 'editorDrafts' | 'frameEditorDraftsByFileId' | 'openFiles'>,
  fileId: string
): boolean {
  if (fileId in state.editorDrafts) {
    return true
  }
  const frameBaseline = state.frameEditorDraftsByFileId[fileId]
  if (
    frameBaseline !== undefined &&
    !frameBaseline.locallyEdited &&
    frameBaseline.draft?.dirtyDraftContent !== undefined
  ) {
    return true
  }
  return state.openFiles.some((file) => file.id === fileId && file.isDirty === true)
}

export function omitFileKeys<T>(
  record: Record<string, T>,
  keysToOmit: ReadonlySet<string>
): Record<string, T> {
  let copy: Record<string, T> | null = null
  for (const id of keysToOmit) {
    if (id in record) {
      copy ??= { ...record }
      delete copy[id]
    }
  }
  return copy ?? record
}

export function createEditorDraftState(set: EditorSet): EditorDraftState {
  return {
    editorDrafts: {},
    frameEditorDraftsByFileId: {},
    setCsvPreviewOnly: (fileId, enabled) =>
      set((state) => {
        const file = state.openFiles.find((candidate) => candidate.id === fileId)
        if (!file || Boolean(file.csvPreviewOnly) === enabled) {
          return state
        }
        return {
          openFiles: state.openFiles.map((candidate) =>
            candidate.id === fileId
              ? { ...candidate, csvPreviewOnly: enabled || undefined }
              : candidate
          )
        }
      }),
    setEditorDraft: (fileId, content) =>
      set((s) => {
        const viewIds = [fileId, ...editorBufferSiblingViewIds(s, fileId)]
        // Read-only drafts could trigger dirty/autosave/hot-exit overwrite of agent transcripts; refuse them.
        const file = s.openFiles.find((f) => f.id === fileId)
        if (file?.readOnly === true || file?.csvPreviewOnly === true) {
          return s
        }
        const nextBaselines = markFrameBaselinesLocallyEdited(s.frameEditorDraftsByFileId, viewIds)
        const draftsUnchanged = viewIds.every((id) => s.editorDrafts[id] === content)
        if (draftsUnchanged && nextBaselines === s.frameEditorDraftsByFileId) {
          return s
        }
        const patch: Partial<Pick<AppState, 'editorDrafts' | 'frameEditorDraftsByFileId'>> = {}
        if (!draftsUnchanged) {
          const next = { ...s.editorDrafts }
          for (const id of viewIds) {
            next[id] = content
          }
          patch.editorDrafts = next
        }
        if (nextBaselines !== s.frameEditorDraftsByFileId) {
          patch.frameEditorDraftsByFileId = nextBaselines
        }
        return patch
      }),
    clearEditorDraft: (fileId) => set((s) => clearEditorDraftsOf(s, [fileId])),
    clearEditorDrafts: (fileIds) => set((s) => clearEditorDraftsOf(s, fileIds))
  }
}
