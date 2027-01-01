// Hydrate editor drafts and disk signatures carried on layout frames, clearing dropped workspaces and adopting late main updates without clobbering local typing (REVIEW-55988).

import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { EditorDraft } from '#shared/workspace-layout/persistence/workspace-layout-beside'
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

/** The files a frame brings a tab of that this window did not have yet. */
export function arrivingEditorFiles(
  drawn: AppState['unifiedTabsByWorktree'],
  built: AppState['unifiedTabsByWorktree'],
  keys: readonly string[],
  /** Also names a tab drawn as one already here; null: only the drawn tabs tell. */
  arrivingFiles: (key: string) => readonly string[] | null = () => null,
  /** Drawn here before the first frame, without main's stored text. */
  drawnWithoutText: ReadonlySet<string> = new Set()
): ReadonlySet<string> {
  return new Set(
    keys.flatMap((key) => {
      const arriving = arrivingFiles(key)
      if (arriving) {
        return arriving
      }
      const drawnTabIds = new Set(drawn[key]?.map((tab) => tab.id))
      return (built[key] ?? []).flatMap((tab) =>
        drawnTabIds.has(tab.id) && !drawnWithoutText.has(tab.entityId) ? [] : [tab.entityId]
      )
    })
  )
}

type FrameEditorDraftPatch = Partial<
  Pick<
    AppState,
    'editorDrafts' | 'editorBuffers' | 'frameEditorDraftsByFileId' | 'strandedEditorDrafts'
  >
>

type FrameEditorDraftResult = {
  readonly files: OpenFile[]
  readonly patch: FrameEditorDraftPatch
}

/** The further unsaved texts main stores for a file go along with the one this window takes over. */
function withTakenStrandedDrafts(
  held: AppState['strandedEditorDrafts'],
  arriving: AppState['strandedEditorDrafts'],
  takenFiles: readonly OpenFile[]
): AppState['strandedEditorDrafts'] {
  let next = held
  for (const { worktreeId, filePath, runtimeEnvironmentId, executionHostId } of takenFiles) {
    const here = next[worktreeId] ?? []
    const added = (arriving[worktreeId] ?? []).filter(
      (draft) =>
        draft.filePath === filePath &&
        (draft.executionHostId ?? undefined) === (executionHostId ?? undefined) &&
        !here.some(
          (other) =>
            other.filePath === filePath &&
            (other.executionHostId ?? undefined) === (draft.executionHostId ?? undefined) &&
            other.dirtyDraftContent === draft.dirtyDraftContent
        )
    )
    if (added.length > 0) {
      next = {
        ...next,
        [worktreeId]: [
          ...here,
          ...added.map((draft) => ({
            ...draft,
            worktreeId,
            runtimeEnvironmentId,
            ...(executionHostId ? { executionHostId } : {})
          }))
        ]
      }
    }
  }
  return next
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
  readonly built: Pick<LayoutFrameSlices, 'openFiles' | 'editorDrafts' | 'strandedEditorDrafts'>
  readonly keptFiles: readonly OpenFile[]
  readonly addedFiles: readonly OpenFile[]
  readonly droppedFileIds: readonly string[]
  /** Set when frames bring a text only with the file's tab: for any other file they change nothing. */
  readonly arrivingFileIds?: ReadonlySet<string> | null
}): FrameEditorDraftResult {
  const { state, built, keptFiles, addedFiles, droppedFileIds, arrivingFileIds } = params
  let openFiles: OpenFile[] = [...keptFiles, ...addedFiles]
  let editorDrafts = state.editorDrafts
  let editorBuffers = state.editorBuffers
  let baselines = state.frameEditorDraftsByFileId
  const takenFiles: OpenFile[] = []

  const setDraftEntry = (fileId: string, content: string | undefined): void => {
    if (editorDrafts === undefined) {
      return
    }
    const siblingIds =
      state.editorBufferIdOf && state.editorBufferViews
        ? editorBufferSiblingViewIds(
            {
              editorBufferIdOf: state.editorBufferIdOf,
              editorBufferViews: state.editorBufferViews
            },
            fileId
          )
        : []
    const viewIds = [fileId, ...siblingIds]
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

  for (const fileId of droppedFileIds) {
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
    if (nextBaseline) {
      takenFiles.push(file)
    }
  }

  if (keptFiles.length > 0 && built.openFiles.length > 0 && editorDrafts !== undefined) {
    const builtFileById = new Map(built.openFiles.map((file) => [file.id, file]))
    for (const file of keptFiles) {
      const builtFile = builtFileById.get(file.id)
      if (!builtFile || file.mode !== 'edit' || file.readOnly === true) {
        continue
      }
      const nextBaseline = frameDraftBaselineOf(builtFile, built.editorDrafts)
      if (arrivingFileIds && (nextBaseline === null || !arrivingFileIds.has(file.id))) {
        continue
      }
      const prevBaseline = arrivingFileIds ? undefined : baselines?.[file.id]
      const localBaseline = localDraftBaselineOf(file, editorDrafts)
      // No baseline yet: opened here while another window held the file and its draft.
      const untouchedHere = prevBaseline
        ? !prevBaseline.locallyEdited && sameDraftBaseline(localBaseline, prevBaseline.draft)
        : !file.isDirty && editorDrafts[file.id] === undefined
      if (untouchedHere && !sameDraftBaseline(nextBaseline, prevBaseline?.draft ?? null)) {
        const bufferPatch = {
          isDirty: nextBaseline !== null,
          lastKnownDiskSignature: nextBaseline?.lastKnownDiskSignature
        }
        const tabPatch: Partial<OpenFile> =
          nextBaseline && builtFile.fromProjectMove ? { fromProjectMove: true } : {}
        if (editorBuffers !== undefined && state.editorBufferIdOf && state.editorBufferViews) {
          const updated = writeEditorBuffer(
            {
              openFiles,
              editorBuffers,
              editorBufferIdOf: state.editorBufferIdOf,
              editorBufferViews: state.editorBufferViews
            },
            file.id,
            bufferPatch,
            tabPatch
          )
          openFiles = updated.openFiles
          editorBuffers = updated.editorBuffers
        } else {
          openFiles = openFiles.map((candidate) =>
            candidate.id === file.id ? { ...candidate, ...bufferPatch, ...tabPatch } : candidate
          )
        }
        setDraftEntry(file.id, nextBaseline?.dirtyDraftContent)
        setBaseline(file.id, nextBaseline, false)
        takenFiles.push(file)
        continue
      }
      setBaseline(file.id, nextBaseline, prevBaseline?.locallyEdited ?? false)
    }
  }

  const patch: FrameEditorDraftPatch = {}
  if (editorDrafts !== state.editorDrafts) {
    patch.editorDrafts = editorDrafts
  }
  if (editorBuffers !== state.editorBuffers) {
    patch.editorBuffers = editorBuffers
  }
  if (baselines !== state.frameEditorDraftsByFileId) {
    patch.frameEditorDraftsByFileId = baselines
  }
  if (arrivingFileIds && state.strandedEditorDrafts) {
    const stranded = withTakenStrandedDrafts(
      state.strandedEditorDrafts,
      built.strandedEditorDrafts,
      takenFiles
    )
    if (stranded !== state.strandedEditorDrafts) {
      patch.strandedEditorDrafts = stranded
    }
  }
  return { files: openFiles, patch }
}

export function marksWorkspaceMissing(layout: PublishedWorkspaceLayout | undefined): boolean {
  return Object.values(layout?.editorDrafts ?? {}).some((draft) => draft.workspaceMissing)
}
