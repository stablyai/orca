// Hydrate editor drafts and disk signatures carried on layout frames, clearing dropped workspaces and adopting late main updates without clobbering local typing (REVIEW-55988).

import type { EditorDraft } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { writeEditorBuffer } from '../../slices/editor/buffers/editor-buffer-record'
import { editorBufferSiblingViewIds } from '../../slices/editor/buffers/editor-buffer-views'
import type { OpenFile } from '../../slices/editor/types/open-file'
import type { AppState } from '../../types'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'

export type FrameEditorDraftStoreState = Pick<AppState, 'openFiles'> &
  Partial<
    Pick<
      AppState,
      | 'editorDrafts'
      | 'editorBuffers'
      | 'editorBufferIdOf'
      | 'editorBufferViews'
      | 'frameEditorDraftsByFileId'
      | 'strandedEditorDrafts'
    >
  >

export type FrameEditorDraftPatch = Partial<
  Pick<
    AppState,
    'editorDrafts' | 'editorBuffers' | 'frameEditorDraftsByFileId' | 'strandedEditorDrafts'
  >
>

export type FrameEditorDraftResult = {
  readonly files: OpenFile[]
  readonly patch: FrameEditorDraftPatch
}

function frameDraftBaselineOf(
  file: OpenFile,
  editorDrafts: Readonly<Record<string, string>>
): EditorDraft | null {
  if (file.readOnly === true || file.mode !== 'edit') {
    return null
  }
  const content = editorDrafts[file.id]
  if (content === undefined) {
    return null
  }
  return {
    dirtyDraftContent: content,
    ...(file.lastKnownDiskSignature !== undefined
      ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
      : {})
  }
}

function localDraftBaselineOf(
  file: OpenFile,
  editorDrafts: Readonly<Record<string, string>>
): EditorDraft | null {
  if (file.readOnly === true || file.mode !== 'edit' || !file.isDirty) {
    return null
  }
  const content = editorDrafts[file.id]
  if (content === undefined) {
    return null
  }
  return {
    dirtyDraftContent: content,
    ...(file.lastKnownDiskSignature !== undefined
      ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
      : {})
  }
}

function sameDraftBaseline(a: EditorDraft | null, b: EditorDraft | null): boolean {
  if (a === null || b === null) {
    return a === b
  }
  return (
    a.dirtyDraftContent === b.dirtyDraftContent &&
    a.lastKnownDiskSignature === b.lastKnownDiskSignature
  )
}

export function buildLayoutFrameEditorDraftPatch(params: {
  readonly state: FrameEditorDraftStoreState
  readonly built: Pick<LayoutFrameSlices, 'openFiles' | 'editorDrafts'>
  readonly keptFiles: readonly OpenFile[]
  readonly addedFiles: readonly OpenFile[]
  readonly droppedFiles: readonly OpenFile[]
  /** False for a workspace that is gone: its removal has its own notice for unsaved files. */
  readonly isWorkspaceShown: (worktreeId: string) => boolean
}): FrameEditorDraftResult {
  const { state, built, keptFiles, addedFiles, droppedFiles, isWorkspaceShown } = params
  let openFiles: OpenFile[] = [...keptFiles, ...addedFiles]
  let editorDrafts = state.editorDrafts
  let editorBuffers = state.editorBuffers
  let baselines = state.frameEditorDraftsByFileId

  const siblingIdsOf = (fileId: string): readonly string[] => {
    const { editorBufferIdOf, editorBufferViews } = state
    return editorBufferIdOf && editorBufferViews
      ? editorBufferSiblingViewIds({ editorBufferIdOf, editorBufferViews }, fileId)
      : []
  }

  const setDraftEntry = (fileId: string, content: string | undefined): void => {
    if (editorDrafts === undefined) {
      return
    }
    const viewIds = [fileId, ...siblingIdsOf(fileId)]
    for (const id of viewIds) {
      if (content === undefined) {
        if (id in editorDrafts) {
          editorDrafts = editorDrafts === state.editorDrafts ? { ...editorDrafts } : editorDrafts
          delete editorDrafts[id]
        }
      } else if (editorDrafts[id] !== content) {
        editorDrafts = editorDrafts === state.editorDrafts ? { ...editorDrafts } : editorDrafts
        editorDrafts[id] = content
      }
    }
  }

  const setBaseline = (fileId: string, next: EditorDraft | null, locallyEdited: boolean): void => {
    if (baselines === undefined) {
      return
    }
    const current = baselines[fileId]
    if (
      current !== undefined &&
      current.locallyEdited === locallyEdited &&
      sameDraftBaseline(current.draft, next)
    ) {
      return
    }
    baselines = baselines === state.frameEditorDraftsByFileId ? { ...baselines } : baselines
    baselines[fileId] = { draft: next, locallyEdited }
  }

  let stranded = state.strandedEditorDrafts
  // Views of one file share its text, so one that stays open, or was stranded already, holds it.
  const holdingIds = new Set(openFiles.map((file) => file.id))
  for (const file of droppedFiles) {
    const fileId = file.id
    const lost = localDraftBaselineOf(file, state.editorDrafts ?? {})
    // The server closed the tab; a tab closed here has saved or discarded its text by now.
    if (
      lost &&
      stranded &&
      file.runtimeEnvironmentId &&
      isWorkspaceShown(file.worktreeId) &&
      !siblingIdsOf(fileId).some((id) => holdingIds.has(id))
    ) {
      holdingIds.add(fileId)
      const { worktreeId, filePath, relativePath, language, runtimeEnvironmentId } = file
      const draft = { filePath, relativePath, worktreeId, language, runtimeEnvironmentId, ...lost }
      stranded = { ...stranded, [worktreeId]: [...(stranded[worktreeId] ?? []), draft] }
    }
    if (editorDrafts !== undefined && fileId in editorDrafts) {
      editorDrafts = editorDrafts === state.editorDrafts ? { ...editorDrafts } : editorDrafts
      delete editorDrafts[fileId]
    }
    if (baselines !== undefined && fileId in baselines) {
      baselines = baselines === state.frameEditorDraftsByFileId ? { ...baselines } : baselines
      delete baselines[fileId]
    }
  }

  if (baselines !== undefined) {
    const survivingIds = new Set(openFiles.map((file) => file.id))
    for (const fileId of Object.keys(baselines)) {
      if (!survivingIds.has(fileId)) {
        baselines = baselines === state.frameEditorDraftsByFileId ? { ...baselines } : baselines
        delete baselines[fileId]
      }
    }
  }

  for (const file of addedFiles) {
    const nextBaseline = frameDraftBaselineOf(file, built.editorDrafts)
    setDraftEntry(file.id, nextBaseline?.dirtyDraftContent)
    setBaseline(file.id, nextBaseline, false)
  }

  if (keptFiles.length > 0 && built.openFiles.length > 0 && editorDrafts !== undefined) {
    const builtFileById = new Map(built.openFiles.map((file) => [file.id, file]))
    for (const file of keptFiles) {
      const builtFile = builtFileById.get(file.id)
      if (!builtFile || file.mode !== 'edit' || file.readOnly === true) {
        continue
      }
      const nextBaseline = frameDraftBaselineOf(builtFile, built.editorDrafts)
      const prevBaseline = baselines?.[file.id]
      const localBaseline = localDraftBaselineOf(file, editorDrafts)
      if (
        prevBaseline !== undefined &&
        !prevBaseline.locallyEdited &&
        sameDraftBaseline(localBaseline, prevBaseline.draft) &&
        !sameDraftBaseline(nextBaseline, prevBaseline.draft)
      ) {
        const bufferPatch = {
          isDirty: nextBaseline !== null,
          lastKnownDiskSignature: nextBaseline?.lastKnownDiskSignature
        }
        if (editorBuffers !== undefined && state.editorBufferIdOf && state.editorBufferViews) {
          const updated = writeEditorBuffer(
            {
              openFiles,
              editorBuffers,
              editorBufferIdOf: state.editorBufferIdOf,
              editorBufferViews: state.editorBufferViews
            },
            file.id,
            bufferPatch
          )
          openFiles = updated.openFiles
          editorBuffers = updated.editorBuffers
        } else {
          openFiles = openFiles.map((candidate) =>
            candidate.id === file.id ? { ...candidate, ...bufferPatch } : candidate
          )
        }
        setDraftEntry(file.id, nextBaseline?.dirtyDraftContent)
        setBaseline(file.id, nextBaseline, false)
        continue
      }
      setBaseline(file.id, nextBaseline, prevBaseline?.locallyEdited ?? false)
    }
  }

  const patch: FrameEditorDraftPatch = {}
  if (editorDrafts !== state.editorDrafts) {
    patch.editorDrafts = editorDrafts
  }
  if (stranded !== state.strandedEditorDrafts) {
    patch.strandedEditorDrafts = stranded
  }
  if (editorBuffers !== state.editorBuffers) {
    patch.editorBuffers = editorBuffers
  }
  if (baselines !== state.frameEditorDraftsByFileId) {
    patch.frameEditorDraftsByFileId = baselines
  }
  return { files: openFiles, patch }
}
