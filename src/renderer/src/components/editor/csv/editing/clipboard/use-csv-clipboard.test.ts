// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseCsvTextDocument } from '../../document/csv-text-document'
import { useCsvClipboard } from './useCsvClipboard'

describe('useCsvClipboard paste', () => {
  const readClipboardPasteContent = vi.fn()

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  const renderEditor = () => {
    const apply = vi.fn(() => true)
    const fail = vi.fn()
    const document = parseCsvTextDocument('product,price\nOrange,42\nLime,50\n', ',')
    const hooks = renderHook(() =>
      useCsvClipboard({
        document,
        selection: { anchor: { row: 1, column: 0 }, focus: { row: 2, column: 1 } },
        editing: null,
        columns: document.columnCount,
        inspectionRows: null,
        ownerId: 'csv-owner',
        apply,
        fail
      })
    )
    return { apply, fail, ...hooks }
  }

  it.each([
    ['an empty desktop clipboard', { text: '', filePaths: [], linkHtml: '', hasImage: false }],
    ['an image without plain text', { text: '', filePaths: [], linkHtml: '', hasImage: true }],
    ['a failed image probe', {
      text: '',
      filePaths: [],
      linkHtml: '',
      hasImage: false,
      imageProbeError: 'pasteboard unavailable'
    }],
    ['copied files without text', {
      text: '',
      filePaths: ['/tmp/report.png'],
      linkHtml: '',
      hasImage: false
    }]
  ])('keeps the selection for %s', async (_name, content) => {
    readClipboardPasteContent.mockResolvedValue(content)
    Object.defineProperty(globalThis.window, 'api', {
      configurable: true,
      value: { ui: { readClipboardPasteContent } }
    })
    const { result, apply, fail } = renderEditor()

    await act(async () => {
      await result.current.paste()
    })

    expect(apply).not.toHaveBeenCalled()
    expect(fail).not.toHaveBeenCalled()
  })

  it('pastes text into the selection', async () => {
    readClipboardPasteContent.mockResolvedValue({
      text: 'Apple\t7',
      filePaths: [],
      linkHtml: '',
      hasImage: false
    })
    Object.defineProperty(globalThis.window, 'api', {
      configurable: true,
      value: { ui: { readClipboardPasteContent } }
    })
    const { result, apply, fail } = renderEditor()

    await act(async () => {
      await result.current.paste()
    })

    expect(fail).not.toHaveBeenCalled()
    expect(apply).toHaveBeenCalledTimes(1)
    const edits = apply.mock.calls[0][0]
    expect(edits).toEqual([
      { row: 1, column: 0, value: 'Apple' },
      { row: 1, column: 1, value: '7' }
    ])
  })
})
