import type { editor } from 'monaco-editor'

/** Monaco only tracks visible text. An empty save also clears the hidden file marker. */
export type DiffSectionBom = {
  present: boolean
  cleared?: {
    modelId: string
    emptyVersion: number
    saved?: ReadonlySet<number>
    plainFrom?: number
  }
}

export function afterEmptyDiffSave(state: DiffSectionBom): DiffSectionBom {
  const cleared = state.cleared
  return {
    present: false,
    cleared: cleared && { ...cleared, saved: new Set(cleared.saved).add(cleared.emptyVersion) }
  }
}

export function afterDiffModelEdit(
  state: DiffSectionBom,
  modelId: string,
  version: number,
  text: string,
  event: Pick<editor.IModelContentChangedEvent, 'isFlush' | 'isUndoing' | 'isRedoing'>
): DiffSectionBom {
  let { present, cleared } = state
  if (event.isFlush || cleared?.modelId !== modelId) {
    cleared = undefined
  }
  if (cleared && (event.isUndoing || event.isRedoing)) {
    present =
      !cleared.saved?.has(version) &&
      (cleared.plainFrom === undefined || version < cleared.plainFrom)
  } else if (cleared && !present && cleared.plainFrom === undefined) {
    // Existing redo states retain their marker. Only fresh edits start a plain branch.
    cleared = { ...cleared, plainFrom: version }
  } else if (cleared && present && cleared.plainFrom !== undefined) {
    // Typing after undo discards the plain branch from Monaco's redo stack.
    cleared = { ...cleared, plainFrom: undefined }
  }
  if (present && text === '') {
    cleared = { ...cleared, modelId, emptyVersion: version }
  }
  return present === state.present && cleared === state.cleared ? state : { present, cleared }
}
