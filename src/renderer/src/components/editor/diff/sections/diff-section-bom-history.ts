import type { editor } from 'monaco-editor'

type EmptyVersion = { modelId: string; emptyVersion: number }

/** Monaco only tracks visible text. An empty save also clears the hidden file marker. */
export type DiffSectionBom = {
  present: boolean
  cleared?: EmptyVersion & {
    saved?: ReadonlySet<number>
    plainFrom?: number
  }
}

export function afterEmptyDiffSave(
  state: DiffSectionBom,
  written: EmptyVersion,
  currentText: string
): DiffSectionBom {
  const cleared: NonNullable<DiffSectionBom['cleared']> = state.cleared ?? written
  const saved = new Set(cleared.saved)
  if (cleared.modelId === written.modelId) {
    saved.add(written.emptyVersion)
  }
  // A newer empty draft is also clean after this write. Fresh typing must start plain.
  if (state.present && currentText === '') {
    saved.add(cleared.emptyVersion)
  }
  return {
    present: state.present && currentText !== '',
    cleared: { ...cleared, saved }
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
