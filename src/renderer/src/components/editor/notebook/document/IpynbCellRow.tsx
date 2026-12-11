import React, { useCallback } from 'react'
import { IpynbCellSource } from '../cells/IpynbCellEditor'
import { IpynbCellToolbar } from '../cells/IpynbCellToolbar'
import { IpynbCellRunOutputs, IpynbCellRunPrompt } from '../outputs/IpynbCellRun'

type IpynbCell = React.ComponentProps<typeof IpynbCellSource>['cell']
type IpynbCellKind = React.ComponentProps<typeof IpynbCellToolbar>['kind']

type IpynbCellRowProps = {
  fileId: string
  filePath: string
  scrollCacheKey: string
  cellKey: string
  cell: IpynbCell
  index: number
  source: string
  active: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  outputsHidden: boolean
  onKeyDownCapture: (event: React.KeyboardEvent<HTMLElement>, index: number) => void
  onRun: (index: number) => void
  onActivate: (cellKey: string) => void
  onDeactivate: (cellKey: string) => void
  onChangeSource: (index: number, nextSource: string) => void
  onKindChange: (index: number, kind: IpynbCellKind) => void
  onInsert: (index: number, offset: 0 | 1, kind: IpynbCellKind) => void
  onMove: (index: number, direction: -1 | 1) => void
  onDelete: (index: number) => void
}

/** Memoized per-cell row so typing in one cell does not re-render every sibling cell. */
export const IpynbCellRow = React.memo(function IpynbCellRow({
  fileId,
  filePath,
  scrollCacheKey,
  cellKey,
  cell,
  index,
  source,
  active,
  canMoveUp,
  canMoveDown,
  outputsHidden,
  onKeyDownCapture,
  onRun,
  onActivate,
  onDeactivate,
  onChangeSource,
  onKindChange,
  onInsert,
  onMove,
  onDelete
}: IpynbCellRowProps): React.JSX.Element {
  const handleKeyDownCapture = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => onKeyDownCapture(event, index),
    [index, onKeyDownCapture]
  )
  const handleRun = useCallback(() => onRun(index), [index, onRun])
  const handleActivate = useCallback(() => onActivate(cellKey), [cellKey, onActivate])
  const handleDeactivate = useCallback(() => onDeactivate(cellKey), [cellKey, onDeactivate])
  const handleChangeSource = useCallback(
    (nextSource: string) => onChangeSource(index, nextSource),
    [index, onChangeSource]
  )
  const handleKindChange = useCallback(
    (kind: IpynbCellKind) => onKindChange(index, kind),
    [index, onKindChange]
  )
  const handleInsert = useCallback(
    (offset: 0 | 1, kind: IpynbCellKind) => onInsert(index, offset, kind),
    [index, onInsert]
  )
  const handleMove = useCallback((direction: -1 | 1) => onMove(index, direction), [index, onMove])
  const handleDelete = useCallback(() => onDelete(index), [index, onDelete])

  return (
    <section className="group relative flex gap-2 py-1.5" onKeyDownCapture={handleKeyDownCapture}>
      {/* Mirrors the code surface's border and padding so the count shares the first line's box. */}
      <div className="flex w-12 shrink-0 justify-center border-y border-transparent py-1">
        {cell.kind === 'code' ? (
          <IpynbCellRunPrompt
            filePath={filePath}
            cellKey={cellKey}
            executionCount={cell.executionCount}
            onRun={handleRun}
          />
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <IpynbCellSource
          modelKey={cell.id === null ? null : JSON.stringify([fileId, scrollCacheKey, cell.id])}
          cell={cell}
          source={source}
          active={active}
          onActivate={handleActivate}
          onDeactivate={handleDeactivate}
          onChange={handleChangeSource}
        />
        <IpynbCellRunOutputs
          filePath={filePath}
          cellKey={cellKey}
          cell={cell}
          outputsHidden={outputsHidden}
        />
      </div>
      <IpynbCellToolbar
        kind={cell.kind}
        canMoveUp={canMoveUp}
        canMoveDown={canMoveDown}
        onKindChange={handleKindChange}
        onInsert={handleInsert}
        onMove={handleMove}
        onDelete={handleDelete}
      />
    </section>
  )
})
