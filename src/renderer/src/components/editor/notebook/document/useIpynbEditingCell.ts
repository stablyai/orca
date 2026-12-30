import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import { setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import { focusLeftView } from '../../save/flush/editor-stale-view-edit'
import type { ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import { getIpynbCellKey } from './ipynb-source-drafts'
import { hasIpynbSourceDraft } from './useIpynbDocumentEditing'

export type IpynbEditingCell = { key: string; viewState?: editor.ICodeEditorViewState }
type RetainedEditingCell = Required<IpynbEditingCell> & { kind: string; source: string }

const retainedEditingCells = new Map<string, RetainedEditingCell>()

/** The cell this tab was editing when it was hidden, unless that cell has changed since. */
export function retainedIpynbEditingCell(
  notebook: ParsedIpynb | null,
  cacheKey: string
): IpynbEditingCell | null {
  const retained = retainedEditingCells.get(cacheKey)
  const cell = notebook?.cells.find(
    (candidate, index) => getIpynbCellKey(candidate, index) === retained?.key
  )
  return retained && cell?.kind === retained.kind && cell.source === retained.source
    ? retained
    : null
}

export function useIpynbEditingCellRetention({
  editing,
  notebook,
  sourceDrafts,
  cacheKey
}: {
  editing: IpynbEditingCell | null
  notebook: ParsedIpynb | null
  sourceDrafts: Record<string, string>
  cacheKey: string
}) {
  const cellEditorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  const leftCellRef = useRef<{ cell: RetainedEditingCell; focused: EventTarget | null } | null>(
    null
  )

  const snapshotEditingCell = (): RetainedEditingCell | null => {
    const key = editing?.key
    const viewState = cellEditorRef.current?.saveViewState()
    const cell = notebook?.cells.find(
      (candidate, index) => getIpynbCellKey(candidate, index) === key
    )
    if (key === undefined || !viewState || !cell) {
      return null
    }
    const source = hasIpynbSourceDraft(sourceDrafts, key) ? sourceDrafts[key] : cell.source
    return { key, kind: cell.kind, source, viewState }
  }

  // Why: pressing another tab ends editing on blur, before the release hides this one.
  const rememberCellOnFocusLeave = (event: React.FocusEvent): void => {
    const cell = event.relatedTarget && focusLeftView(event) ? snapshotEditingCell() : null
    leftCellRef.current = cell && { cell, focused: event.relatedTarget }
  }

  const retainEditingCell = useEffectEvent((): void => {
    const left = leftCellRef.current
    const cell =
      snapshotEditingCell() ?? (left?.focused === document.activeElement ? left?.cell : null)
    if (cell) {
      setWithLRU(retainedEditingCells, cacheKey, cell)
    } else {
      retainedEditingCells.delete(cacheKey)
    }
  })
  useLayoutEffect(() => () => retainEditingCell(), [])

  return { cellEditorRef, rememberCellOnFocusLeave }
}
