import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import { setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import { focusLeftView } from '../../save/flush/editor-stale-view-edit'
import type { IpynbCell, ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import { getIpynbCellKey } from './ipynb-source-drafts'
import { hasIpynbSourceDraft } from './useIpynbDocumentEditing'

export type IpynbEditingCell = { key: string; viewState?: editor.ICodeEditorViewState | null }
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

const sameCell = (a: IpynbCell, b: IpynbCell): boolean =>
  a.id === b.id && (a.id !== null || (a.kind === b.kind && a.source === b.source))

function uniqueMatchIndex(cells: readonly IpynbCell[], target: IpynbCell): number {
  let matchIndex = -1
  for (let i = 0; i < cells.length; i += 1) {
    if (!sameCell(cells[i], target)) {
      continue
    }
    if (matchIndex !== -1) {
      return -1
    }
    matchIndex = i
  }
  return matchIndex
}

/** Keeps the open editor with its cell when another program rewrites the notebook. */
export function followIpynbEditingCell(
  editing: IpynbEditingCell | null,
  earlier: ParsedIpynb,
  latest: ParsedIpynb,
  viewState: IpynbEditingCell['viewState']
): IpynbEditingCell | null {
  if (!editing) {
    return null
  }
  const index = earlier.cells.findIndex((cell, at) => getIpynbCellKey(cell, at) === editing.key)
  const edited = earlier.cells[index]
  if (!edited) {
    return null
  }
  if (edited.id !== null) {
    return latest.cells.some((cell) => cell.id === edited.id) ? editing : null
  }

  const prev = earlier.cells
  const next = latest.cells
  const shorter = Math.min(prev.length, next.length)

  let above = 0
  while (above < shorter && sameCell(prev[above], next[above])) {
    above += 1
  }
  if (index < above) {
    return editing
  }

  const maxBelow = shorter - above
  let below = 0
  while (
    below < maxBelow &&
    sameCell(prev[prev.length - 1 - below], next[next.length - 1 - below])
  ) {
    below += 1
  }
  if (index >= prev.length - below) {
    const nextIndex = index + (next.length - prev.length)
    return nextIndex === index
      ? editing
      : { key: getIpynbCellKey(next[nextIndex], nextIndex), viewState }
  }

  if (uniqueMatchIndex(prev, edited) !== -1) {
    const matchIndex = uniqueMatchIndex(next, edited)
    if (matchIndex !== -1) {
      return matchIndex === index
        ? editing
        : { key: getIpynbCellKey(next[matchIndex], matchIndex), viewState }
    }
  }

  if (prev.length === next.length) {
    const here = next[index]
    if (
      here &&
      getIpynbCellKey(here, index) === editing.key &&
      !prev.some((cell, i) => i !== index && sameCell(cell, here) && !sameCell(cell, next[i]))
    ) {
      return editing
    }
  }

  return null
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
