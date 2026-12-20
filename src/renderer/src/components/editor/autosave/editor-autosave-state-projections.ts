import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { resolveContinuedRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  editorBufferIdOfView,
  type EditorBufferViewIndex
} from '@/store/slices/editor/buffers/editor-buffer-views'
import { canAutoSaveOpenFile } from './editor-autosave'

export type AutosaveSubscriberInputs = {
  openFiles: AppState['openFiles']
  editorDrafts: AppState['editorDrafts']
  runtimeEnvironments: AppState['runtimeEnvironments']
  editorAutoSave: boolean | undefined
  editorAutoSaveDelayMs: number | undefined
}

export function getAutosaveSubscriberInputs(state: AppState): AutosaveSubscriberInputs {
  return {
    openFiles: state.openFiles,
    editorDrafts: state.editorDrafts,
    runtimeEnvironments: state.runtimeEnvironments,
    editorAutoSave: state.settings?.editorAutoSave,
    editorAutoSaveDelayMs: state.settings?.editorAutoSaveDelayMs
  }
}

export function autosaveSubscriberInputsEqual(
  a: AutosaveSubscriberInputs,
  b: AutosaveSubscriberInputs
): boolean {
  return a.runtimeEnvironments === b.runtimeEnvironments && autosaveEditorInputsEqual(a, b)
}

export function autosaveEditorInputsEqual(
  a: AutosaveSubscriberInputs,
  b: AutosaveSubscriberInputs
): boolean {
  return (
    a.openFiles === b.openFiles &&
    a.editorDrafts === b.editorDrafts &&
    a.editorAutoSave === b.editorAutoSave &&
    a.editorAutoSaveDelayMs === b.editorAutoSaveDelayMs
  )
}

export function refreshedAutosaveRecords(
  previous: AppState['runtimeEnvironments'],
  state: AppState
): Set<string> {
  const refreshed = new Set<string>()
  if (!state.settings?.editorAutoSave || !state.openFiles.length) {
    return refreshed
  }
  const before = new Map(previous.map((host) => [host.id, host]))
  const after = new Map(state.runtimeEnvironments.map((host) => [host.id, host]))
  for (const file of state.openFiles) {
    const generation = file.operationProvenance?.generation
    const id = generation?.route.runtimeEnvironmentId
    const revision = generation?.runtimePairingRevision
    if (!file.isDirty || !id || revision === undefined) {
      continue
    }
    const old = before.get(id)
    const host = after.get(id)
    if (!old || !host) {
      continue
    }
    const current = host.pairingRevision ?? host.createdAt
    // A managed host can prove its key in a later catalog at the same revision.
    const pairingChanged = (old.pairingRevision ?? old.createdAt) !== current
    const keyArrived = !old.hostKeyFingerprint && host.hostKeyFingerprint
    if (
      current !== revision &&
      (pairingChanged || keyArrived) &&
      resolveContinuedRuntimeEnvironmentRevision(id, revision) === current
    ) {
      refreshed.add(editorBufferIdOfView(state, file.id))
    }
  }
  return refreshed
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
