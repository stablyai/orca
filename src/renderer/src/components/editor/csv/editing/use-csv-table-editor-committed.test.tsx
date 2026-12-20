// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { parseCsvTextDocument, type CsvTableMutation } from '../document/csv-text-document'
import { useCsvTableEditor } from './useCsvTableEditor'

const cells: CsvTableMutation = {
  kind: 'cells',
  edits: [{ row: 1, column: 1, value: '11' }]
}

afterEach(() => {
  // happy-dom document stays across tests; the editor mounts no timers here.
})

function mountEditor(document: ReturnType<typeof parseCsvTextDocument>) {
  let content = document.source
  const { result, rerender } = renderHook(
    ({ doc }: { doc: ReturnType<typeof parseCsvTextDocument> }) =>
      useCsvTableEditor({
        document: doc,
        inspectionRows: null,
        onContentChange: (next) => {
          content = next
        },
        onStructureChange: () => {}
      }),
    { initialProps: { doc: document } }
  )
  return {
    result,
    content: () => content,
    apply: (mutation: CsvTableMutation) => {
      let source: string | null = null
      act(() => {
        source = result.current.apply(mutation) ? content : null
      })
      // The host replaces the document with the committed source, as CsvViewer does.
      rerender({
        doc: source === null ? document : parseCsvTextDocument(source, document.delimiter)
      })
    }
  }
}

describe('useCsvTableEditor commit tracking', () => {
  it('keeps a selected cell committed through the editor itself', () => {
    const { result, apply } = mountEditor(
      parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    )
    act(() => {
      result.current.interaction!.select(1, 1, false)
    })
    expect(result.current.selection).not.toBeNull()

    apply(cells)

    expect(result.current.selection).toEqual({
      anchor: { row: 1, column: 1 },
      focus: { row: 1, column: 1 }
    })
  })

  it('still clears a selection when a reload swaps the records', () => {
    const initial = parseCsvTextDocument('name,total\nAlice,10\nBob,20\n', ',')
    const { result, rerender } = renderHook(
      ({ doc }: { doc: ReturnType<typeof parseCsvTextDocument> }) =>
        useCsvTableEditor({
          document: doc,
          inspectionRows: null,
          onContentChange: () => {},
          onStructureChange: () => {}
        }),
      { initialProps: { doc: initial } }
    )
    act(() => {
      result.current.interaction!.select(1, 0, false)
    })
    expect(result.current.selection).not.toBeNull()

    const swapped = parseCsvTextDocument('name,total\nBob,20\nAlice,10\n', ',')
    rerender({ doc: swapped })

    expect(result.current.selection).toBeNull()
  })
})
