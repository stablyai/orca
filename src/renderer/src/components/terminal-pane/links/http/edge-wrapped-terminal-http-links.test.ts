import type { IBufferLine } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerHttpLinkStoreAccessor } from '@/lib/browser/navigation/http-link-routing'
import { openHttpLinkAtBufferPosition } from './terminal-url-link-hit-testing'

const COLS = 40
const WIDE_GLYPH = '界'
const openUrlMock = vi.fn()

function makeBufferLine(content: string, cols = COLS): IBufferLine {
  return makeBufferLineFromCells(
    Array.from(content, (text) => ({ text, width: text === WIDE_GLYPH ? 2 : 1 })),
    cols
  )
}

function makeBufferLineFromCells(
  cells: { text: string; width: number }[],
  cols = COLS
): IBufferLine {
  const columns: number[] = []
  let column = 0
  let text = ''
  for (const cell of cells) {
    text += cell.text
    for (let index = 0; index < cell.text.length; index++) {
      columns.push(column)
    }
    column += cell.width
  }
  while (column < cols) {
    text += ' '
    columns.push(column)
    column++
  }
  columns.push(column)

  return {
    isWrapped: false,
    length: cols,
    translateToString: (
      _trimRight?: boolean,
      startColumn = 0,
      endColumn = text.length,
      outColumns?: number[]
    ) => {
      outColumns?.splice(0, outColumns.length, ...columns.slice(startColumn, endColumn + 1))
      return text.slice(startColumn, endColumn)
    }
  } as IBufferLine
}

describe('edge-wrapped terminal HTTP links', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { api: { shell: { openUrl: openUrlMock } } })
    registerHttpLinkStoreAccessor(() => ({
      settings: { openLinksInApp: false },
      setActiveWorktree: vi.fn(),
      createBrowserTab: vi.fn()
    }))
    openUrlMock.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('opens both rows of a URL hard-wrapped inside two-column TUI padding', () => {
    const padding = 2
    const url = 'https://example.com/example-project/pull/1234567890'
    const width = COLS - padding * 2
    const margin = ' '.repeat(padding)
    const rows = [
      makeBufferLine(`${margin}${url.slice(0, width)}${margin}`),
      makeBufferLine(`${margin}${url.slice(width)}${margin}`)
    ]
    for (const y of [1, 2]) {
      openUrlMock.mockReset()
      expect(
        openHttpLinkAtBufferPosition({ getLine: (y) => rows[y] }, { x: padding + 2, y }, COLS, {
          worktreeId: 'wt-1',
          modifierHeld: true
        })
      ).toBe(true)
      expect(openUrlMock).toHaveBeenCalledExactlyOnceWith(url)
    }
  })

  it('opens a URL when a wide glyph starts the continuation row', () => {
    const prefix = 'https://example.com/wide/'
    const firstRow = `${prefix}${'c'.repeat(COLS - 1 - prefix.length)}`
    const continuationRow = `${WIDE_GLYPH}/tail`
    const expectedUrl = new URL(`${firstRow}${continuationRow}`).toString()
    const rows = [makeBufferLine(firstRow), makeBufferLine(continuationRow)]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 11, y: 1 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)

    openUrlMock.mockReset()
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 3, y: 2 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)
  })

  it.each(['Description: 123', 'Description:', 'HTTP/2:200', 'HTTP/1.1 200 OK', 'HTTP/2 200'])(
    'does not append a %s label when a complete URL ends at the terminal edge',
    (labelRow) => {
      const firstRow = `https://example.com/${'a'.repeat(COLS - 1 - 'https://example.com/'.length)}/`
      const rows = [makeBufferLine(firstRow), makeBufferLine(labelRow)]
      const buffer = { getLine: (y: number) => rows[y] }

      expect(firstRow).toHaveLength(COLS)
      expect(
        openHttpLinkAtBufferPosition(buffer, { x: 11, y: 1 }, COLS, {
          worktreeId: 'wt-1',
          modifierHeld: true
        })
      ).toBe(true)
      expect(openUrlMock).toHaveBeenCalledOnce()
      expect(openUrlMock).toHaveBeenCalledWith(firstRow)

      openUrlMock.mockReset()
      expect(
        openHttpLinkAtBufferPosition(buffer, { x: 2, y: 2 }, COLS, {
          worktreeId: 'wt-1',
          modifierHeld: true
        })
      ).toBe(false)
      expect(openUrlMock).not.toHaveBeenCalled()
    }
  )

  it('does not append an adjacent URL that starts on the next row', () => {
    const firstRow = `https://example.com/${'a'.repeat(COLS - 'https://example.com/'.length)}`
    const secondRow = 'https://two.test/path'
    const rows = [makeBufferLine(firstRow), makeBufferLine(secondRow)]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 11, y: 1 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(firstRow)

    openUrlMock.mockReset()
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 11, y: 2 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(secondRow)
  })

  it('reconstructs a narrow-terminal URL spanning more than 20 rows from either end', () => {
    const url = `https://example.com/${'a'.repeat(1_000)}`
    const rowTexts = Array.from({ length: Math.ceil(url.length / COLS) }, (_value, index) =>
      url.slice(index * COLS, (index + 1) * COLS)
    )
    const rows = rowTexts.map((row) => makeBufferLine(row))
    const buffer = { getLine: (y: number) => rows[y] }

    expect(url.length).toBeLessThanOrEqual(2_048)
    expect(rowTexts.length).toBeGreaterThan(20)
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 11, y: 1 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(url)

    openUrlMock.mockReset()
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 5, y: rowTexts.length }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(url)
  })

  it('does not glue a mid-row URL to a next-line Windows path', () => {
    const firstRow = 'Repo: https://example.com/repo/'
    const secondRow = 'C:\\Users\\demo\\project\\file.ts'
    const rows = [makeBufferLine(firstRow), makeBufferLine(secondRow)]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(
      openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith('https://example.com/repo/')
  })

  it('drops closing underscore emphasis on an edge-wrapped URL', () => {
    const firstRow = `(__https://example.com/${'a'.repeat(COLS - '(__https://example.com/'.length)}`
    const secondRow = 'tail_part__).'
    const expectedUrl = `${firstRow.slice(3)}tail_part`
    const rows = [makeBufferLine(firstRow), makeBufferLine(secondRow)]
    const buffer = { getLine: (y: number) => rows[y] }

    for (const position of [
      { x: 6, y: 1 },
      { x: 3, y: 2 }
    ]) {
      openUrlMock.mockReset()
      expect(
        openHttpLinkAtBufferPosition(buffer, position, COLS, {
          worktreeId: 'wt-1',
          modifierHeld: true
        })
      ).toBe(true)
      expect(openUrlMock).toHaveBeenCalledExactlyOnceWith(expectedUrl)
    }

    openUrlMock.mockReset()
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 2, y: 1 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(false)
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 10, y: 2 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(false)
  })

  it('opens a PowerShell list URL that stops one column short of the edge from any row', () => {
    const rows = [
      'Uri : https://example.com/docs/aaaaaaaa',
      '      bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      '      ?page=2'
    ].map((row) => makeBufferLine(row))
    for (const y of [1, 2, 3]) {
      openUrlMock.mockReset()
      expect(
        openHttpLinkAtBufferPosition({ getLine: (y) => rows[y] }, { x: 8, y }, COLS, {
          worktreeId: 'wt-1',
          modifierHeld: true
        })
      ).toBe(true)
      expect(openUrlMock).toHaveBeenCalledExactlyOnceWith(
        'https://example.com/docs/aaaaaaaabbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb?page=2'
      )
    }
  })

  it.each([
    ['a bare host', 'Uri : https://aaaaaaaaaaaaa.example.com', '      @other.example/'],
    ['another indent', 'Uri : https://example.com/docs/aaaaaaaa', '    summary'],
    ['several words', 'Uri : https://example.com/docs/aaaaaaaa', '      summary available'],
    ['an earlier end', 'Uri : https://example.com/docs/aaaaaaa', '      summary']
  ])('does not extend a PowerShell list URL after %s', (_case, firstRow, secondRow) => {
    const rows = [makeBufferLine(firstRow), makeBufferLine(secondRow)]
    openHttpLinkAtBufferPosition({ getLine: (y) => rows[y] }, { x: 8, y: 1 }, COLS, {
      worktreeId: 'wt-1',
      modifierHeld: true
    })
    expect(openUrlMock).toHaveBeenCalledExactlyOnceWith(
      new URL(firstRow.slice('Uri : '.length)).toString()
    )
  })
})
