import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  editorBufferIdOfView,
  type EditorBufferViewIndex
} from '@/store/slices/editor/buffers/editor-buffer-views'
import { canAutoSaveOpenFile } from '@/lib/editor/autosave/editor-autosave'

export type AutosaveSubscriberInputs = {
  openFiles: AppState['openFiles']
  editorDrafts: AppState['editorDrafts']
  editorAutoSave: boolean | undefined
  editorAutoSaveDelayMs: number | undefined
  // Moves when a server's connection was replaced, so it can take the saves it missed.
  environmentSshStateEpoch: AppState['environmentSshStateEpoch']
}

export function getAutosaveSubscriberInputs(state: AppState): AutosaveSubscriberInputs {
  return {
    openFiles: state.openFiles,
    editorDrafts: state.editorDrafts,
    editorAutoSave: state.settings?.editorAutoSave,
    editorAutoSaveDelayMs: state.settings?.editorAutoSaveDelayMs,
    environmentSshStateEpoch: state.environmentSshStateEpoch
  }
}

export function autosaveSubscriberInputsEqual(
  a: AutosaveSubscriberInputs,
  b: AutosaveSubscriberInputs
): boolean {
  return (
    a.openFiles === b.openFiles &&
    a.editorDrafts === b.editorDrafts &&
    a.editorAutoSave === b.editorAutoSave &&
    a.editorAutoSaveDelayMs === b.editorAutoSaveDelayMs &&
    a.environmentSshStateEpoch === b.environmentSshStateEpoch
  )
}

/** Pick one dirty writable view per record for restart saves; read-only/preview siblings must not refuse the record’s save. */
export function restartSaveTargets(
  state: Pick<AppState, 'openFiles'> & EditorBufferViewIndex
): OpenFile[] {
  const targets = new Map<string, OpenFile>()
  for (const file of state.openFiles) {
    if (!file.isDirty) {
      continue
    }
    const recordId = editorBufferIdOfView(state, file.id)
    const chosen = targets.get(recordId)
    if (!chosen || (!canAutoSaveOpenFile(chosen) && canAutoSaveOpenFile(file))) {
      targets.set(recordId, file)
    }
  }
  return [...targets.values()]
}

/** Paths held by more than one dirty record, e.g. an edit tab plus an unstaged diff. */
export function getDuplicateDirtySavePaths(files: OpenFile[]): string[] {
  const counts = new Map<string, number>()
  for (const file of files) {
    counts.set(file.filePath, (counts.get(file.filePath) ?? 0) + 1)
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([filePath]) => filePath)
}
