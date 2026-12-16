// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseIpynb } from './ipynb-parse'
import { useIpynbDocumentEditing } from './useIpynbDocumentEditing'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function openNotebook(cells: { source: string; id?: string }[]) {
  vi.useFakeTimers()
  return renderHook(() => {
    const [content, setContent] = useState(() =>
      JSON.stringify({ cells: cells.map((cell) => ({ cell_type: 'code', ...cell })) })
    )
    const notebook = parseIpynb(content)
    const editing = useIpynbDocumentEditing({
      content,
      fileId: 'test.ipynb',
      notebook,
      onContentChange: setContent,
      onDirtyStateHint: () => {},
      onDeactivateEditor: () => {}
    })
    return { ...editing, cells: notebook.cells }
  }).result
}

it('moves the latest cells without reverting an intervening edit or completed run', () => {
  const view = openNotebook([
    { id: 'a', source: '1' },
    { id: 'b', source: '2' }
  ])
  act(() => view.current.moveCell(0, 1))
  const newer = JSON.stringify({
    cells: [
      {
        cell_type: 'code',
        id: 'a',
        source: '1',
        outputs: [{ output_type: 'stream', text: '1\n' }]
      },
      { cell_type: 'code', id: 'b', source: '3' }
    ]
  })
  act(() => view.current.applyContent(newer))
  act(() => vi.advanceTimersToNextFrame())
  expect(view.current.cells).toMatchObject([
    { id: 'b', source: '3' },
    { id: 'a', outputs: [{ kind: 'stream', text: '1\n' }] }
  ])
})

it('does not delete by stale position after a same-kind legacy reorder', () => {
  const view = openNotebook([{ source: '1' }, { source: '2' }])
  act(() => {
    view.current.moveCell(0, 1)
    view.current.deleteCell(0)
  })
  act(() => vi.advanceTimersToNextFrame())
  expect(view.current.cells.map((cell) => cell.source)).toEqual(['2', '1'])
})

it('moves a pending draft with its legacy cell, not its old position', () => {
  const view = openNotebook([{ source: '1' }, { source: '2' }])
  act(() => view.current.moveCell(0, 1))
  act(() => view.current.updateCellSource(1, '3'))
  act(() => vi.advanceTimersToNextFrame())
  expect(view.current.cells.map((cell) => cell.source)).toEqual(['3', '1'])
  expect(view.current.sourceDrafts).toEqual({})
})
