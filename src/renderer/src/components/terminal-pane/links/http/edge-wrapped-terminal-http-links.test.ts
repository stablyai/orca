import type { IBufferLine } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerHttpLinkStoreAccessor } from '@/lib/browser/navigation/http-link-routing'
import { openHttpLinkAtBufferPosition } from './terminal-url-link-hit-testing'

const COLS = 40
const WIDE_GLYPH = '界'
const openUrlMock = vi.fn()

function makeBufferLine(
  content: string,
  cols = COLS,
  isWrapped = false,
  unwrittenFinalCell = false
): IBufferLine {
  const line = makeBufferLineFromCells(
    Array.from(content, (text) => ({ text, width: text === WIDE_GLYPH ? 2 : 1 })),
    cols,
    isWrapped
  )
  return unwrittenFinalCell
    ? (Object.assign(line, {
        getCell: (column: number) => (column === cols - 1 ? { getChars: () => '' } : undefined)
      }) as IBufferLine)
    : line
}

function makeBufferLineFromCells(
  cells: { text: string; width: number }[],
  cols = COLS,
  isWrapped = false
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
    isWrapped,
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
    const continuationRow = `${WIDE_GLYPH}tail`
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

  it('opens a URL when a multi-code-point wide cell starts the continuation row', () => {
    const wideCell = '👩‍💻'
    const prefix = 'https://example.com/wide/'
    const firstRow = `${prefix}${'c'.repeat(COLS - 1 - prefix.length)}`
    const continuationRow = `${wideCell}tail`
    const expectedUrl = new URL(`${firstRow}${continuationRow}`).toString()
    const rows = [
      makeBufferLine(firstRow),
      makeBufferLineFromCells([
        { text: wideCell, width: 2 },
        ...Array.from('tail', (text) => ({ text, width: 1 }))
      ])
    ]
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
      openHttpLinkAtBufferPosition(buffer, { x: 1, y: 2 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)
  })

  it('does not use the wide-glyph tolerance for an ASCII continuation row', () => {
    const firstRow = `https://example.com/${'a'.repeat(COLS - 1 - 'https://example.com/'.length)}`
    const rows = [makeBufferLine(firstRow), makeBufferLine('next')]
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
      openHttpLinkAtBufferPosition(buffer, { x: 2, y: 2 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(false)
    expect(openUrlMock).not.toHaveBeenCalled()
  })

  it.each(['Description: 123', 'Description:', 'HTTP/2:200'])(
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

  it('keeps a full-width continuation row that ends in a colon', () => {
    const prefix = 'https://example.com/'
    const firstRow = `${prefix}${'a'.repeat(COLS - prefix.length)}`
    const secondRow = `${'b'.repeat(COLS - 1)}:`
    const thirdRow = 'tail'
    const expectedUrl = new URL(`${firstRow}${secondRow}${thirdRow}`).toString()
    const rows = [makeBufferLine(firstRow), makeBufferLine(secondRow), makeBufferLine(thirdRow)]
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
      openHttpLinkAtBufferPosition(buffer, { x: 20, y: 2 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)
  })

  it('keeps a short colon-bearing URL continuation', () => {
    const firstRow = `https://example.com/${'a'.repeat(COLS - 'https://example.com/'.length)}`
    const secondRow = 'urn:abc'
    const expectedUrl = `${firstRow}${secondRow}`
    const rows = [makeBufferLine(firstRow), makeBufferLine(secondRow)]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 4, y: 2 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)
  })

  it('does not count text before the URL against the URL length limit', () => {
    const cols = 200
    const prefix = `${'P'.repeat(179)} `
    const url = `https://example.com/${'a'.repeat(1_880)}`
    const displayed = `${prefix}${url}`
    const rowTexts = Array.from({ length: Math.ceil(displayed.length / cols) }, (_value, index) =>
      displayed.slice(index * cols, (index + 1) * cols)
    )
    const rows = rowTexts.map((row) => makeBufferLine(row, cols))
    const buffer = { getLine: (y: number) => rows[y] }

    expect(url).toHaveLength(1_900)
    expect(displayed.length).toBeGreaterThan(2_048)
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 191, y: 1 }, cols, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(url)

    openUrlMock.mockReset()
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 10, y: rows.length }, cols, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(url)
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

  it('reconstructs a wide-glyph URL whose row span exceeds the single-width column bound', () => {
    const wideCount = 1_100
    const url = `https://example.com/${WIDE_GLYPH.repeat(wideCount)}`
    const rowTexts: string[] = []
    let row = ''
    let width = 0
    for (const char of url) {
      const charWidth = char === WIDE_GLYPH ? 2 : 1
      if (width + charWidth > COLS) {
        rowTexts.push(row)
        row = ''
        width = 0
      }
      row += char
      width += charWidth
    }
    if (row.length > 0) {
      rowTexts.push(row)
    }
    const rows = rowTexts.map((rowText) => makeBufferLine(rowText))
    const buffer = { getLine: (y: number) => rows[y] }

    expect(url.length).toBeLessThanOrEqual(2_048)
    expect(rowTexts.length).toBeGreaterThan(Math.ceil(2_048 / COLS) + 1)
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 5, y: rowTexts.length }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(new URL(url).toString())
  })

  it('joins an edge-wrapped URL across PowerShell hard-newline rows', () => {
    const cols = 80
    const prefix = 'https://example.com/orca-14291/'
    const firstRow = `${prefix}${'a'.repeat(cols - prefix.length)}`
    const continuationRow = '/wrapped-url-part-two'
    const expectedUrl = `${firstRow}${continuationRow}`
    const rows = [makeBufferLine(firstRow, cols), makeBufferLine(continuationRow, cols)]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(firstRow).toHaveLength(cols)
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, cols, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)

    openUrlMock.mockReset()
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 2, y: 2 }, cols, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)
  })

  it('joins a double-slash path continuation after the URL path has started', () => {
    const prefix = 'https://example.com/docs/'
    const firstRow = `${prefix}${'a'.repeat(COLS - prefix.length)}`
    const continuationRow = '//foo/bar'
    const expectedUrl = `${firstRow}${continuationRow}`
    const rows = [makeBufferLine(firstRow), makeBufferLine(continuationRow)]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(
      openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)
  })

  it('joins a hostname split at the terminal edge when the next row extends its domain', () => {
    const firstRow = `https://${'a'.repeat(COLS - 'https://'.length)}`
    const continuationRow = '.example/path'
    const rows = [makeBufferLine(firstRow), makeBufferLine(continuationRow)]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(firstRow).toHaveLength(COLS)
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(`${firstRow}${continuationRow}`)
  })

  it('joins a PowerShell Format-List hanging-indent URL remainder', () => {
    const cols = 80
    const padding = 2
    const label = 'DocumentationUri : '
    const urlPrefix = 'https://example.com/docs/'
    const firstRowPrefix = `${' '.repeat(padding)}${label}${urlPrefix}`
    const urlRemainder = 'lear'.padEnd(cols - padding - 1 - firstRowPrefix.length, 'n')
    const firstRow = `${firstRowPrefix}${urlRemainder}`
    const continuationRow = `${' '.repeat(padding + label.length)}ning-powershell/guide.md`
    const expectedUrl = `${urlPrefix}${urlRemainder}ning-powershell/guide.md`
    const rows = [
      makeBufferLine(firstRow, cols, false, true),
      makeBufferLine(continuationRow, cols)
    ]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(firstRow).toHaveLength(cols - padding - 1)
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, cols, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)
  })

  it('preserves PowerShell Format-List alignment across multiple hard-newline rows', () => {
    const cols = 80
    const padding = 2
    const label = 'DocumentationUri : '
    const urlPrefix = 'https://example.com/docs/'
    const firstRowPrefix = `${' '.repeat(padding)}${label}${urlPrefix}`
    const firstRemainder = 'a'.repeat(cols - 1 - firstRowPrefix.length)
    const firstRow = `${firstRowPrefix}${firstRemainder}`
    const continuationPadding = padding + label.length
    const middleRemainder = 'b'.repeat(cols - 1 - continuationPadding)
    const middleRow = `${' '.repeat(continuationPadding)}${middleRemainder}`
    const finalRemainder = `${' '.repeat(continuationPadding)}c-tail`
    const expectedUrl = `${urlPrefix}${firstRemainder}${middleRemainder}c-tail`
    const rows = [
      makeBufferLine(firstRow, cols, false, true),
      makeBufferLine(middleRow, cols, false, true),
      makeBufferLine(finalRemainder, cols)
    ]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(firstRow).toHaveLength(cols - 1)
    expect(middleRow).toHaveLength(cols - 1)
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, cols, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)
  })

  it.each(['/guide', '?page=2', '%20tail'])(
    'joins a flush-left Format-List URL remainder starting with %s',
    (remainder) => {
      const cols = 80
      const label = 'DocumentationUri : '
      const urlPrefix = 'https://example.com/docs'
      const urlRemainder = 'a'.repeat(cols - 1 - label.length - urlPrefix.length)
      const firstRow = `${label}${urlPrefix}${urlRemainder}`
      const continuationRow = `${' '.repeat(label.length)}${remainder}`
      const expectedUrl = `${urlPrefix}${urlRemainder}${remainder}`
      const rows = [
        makeBufferLine(firstRow, cols, false, true),
        makeBufferLine(continuationRow, cols)
      ]
      const buffer = { getLine: (y: number) => rows[y] }

      expect(firstRow).toHaveLength(cols - 1)
      expect(
        openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, cols, {
          worktreeId: 'wt-1',
          modifierHeld: true
        })
      ).toBe(true)
      expect(openUrlMock).toHaveBeenCalledOnce()
      expect(openUrlMock).toHaveBeenCalledWith(new URL(expectedUrl).toString())
    }
  )

  it('does not join an aligned Format-List row when the URL ended far from the edge', () => {
    const cols = 80
    const label = 'DocumentationUri : '
    const firstRow = `${label}https://example.com/docs/`
    const continuationRow = `${' '.repeat(label.length)}summary`
    const rows = [
      makeBufferLine(firstRow, cols, false, true),
      makeBufferLine(continuationRow, cols)
    ]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(
      openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, cols, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(new URL('https://example.com/docs/').toString())
  })

  it.each([
    ['https://example.com/docs/', '  summary available', 'https://example.com/docs/'],
    ['https://example.com/docs', '/usr/bin', 'https://example.com/docs'],
    ['https://trusted.example', '  @attacker.example/', 'https://trusted.example/']
  ])(
    'does not join unrelated hard-newline content after %s',
    (firstRow, secondRow, expectedUrl) => {
      const rows = [makeBufferLine(firstRow), makeBufferLine(secondRow)]
      const buffer = { getLine: (y: number) => rows[y] }

      expect(
        openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, COLS, {
          worktreeId: 'wt-1',
          modifierHeld: true
        })
      ).toBe(true)
      expect(openUrlMock).toHaveBeenCalledOnce()
      expect(openUrlMock).toHaveBeenCalledWith(expectedUrl)
    }
  )

  it('does not join a non-domain continuation to an authority-only URL', () => {
    const firstRow = `https://${'a'.repeat(COLS - 'https://'.length)}`
    const continuationRow = 'summary/path'
    const rows = [makeBufferLine(firstRow), makeBufferLine(continuationRow)]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(
      openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(new URL(firstRow).toString())
  })

  it('preserves a space at the start of an xterm soft-wrapped row', () => {
    const cols = 80
    const prefix = 'DocumentationUri : https://example.com/docs/'
    const firstRow = `${prefix}${'a'.repeat(cols - prefix.length)}`
    const rows = [makeBufferLine(firstRow, cols), makeBufferLine(' next-word', cols, true)]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(
      openHttpLinkAtBufferPosition(buffer, { x: firstRow.indexOf('https') + 8, y: 1 }, cols, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(
      `https://example.com/docs/${'a'.repeat(cols - prefix.length)}`
    )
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

  it('does not create an edge candidate for a scheme embedded in a word', () => {
    const embeddedUrl = `abchttps://example.com/${'a'.repeat(
      COLS - 'abchttps://example.com/'.length
    )}`
    const rows = [makeBufferLine(embeddedUrl), makeBufferLine('tail')]
    const buffer = { getLine: (y: number) => rows[y] }

    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 10, y: 1 }, COLS, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(false)
    expect(openUrlMock).not.toHaveBeenCalled()
  })

  it('keeps a URL under the length limit when its final row also contains a label', () => {
    const cols = 200
    const url = `https://example.com/${'a'.repeat(2_020)}`
    const displayed = `${url} ${'L'.repeat(159)}`
    const rowTexts = Array.from({ length: Math.ceil(displayed.length / cols) }, (_value, index) =>
      displayed.slice(index * cols, (index + 1) * cols)
    )
    const rows = rowTexts.map((row) => makeBufferLine(row, cols))
    const buffer = { getLine: (y: number) => rows[y] }

    expect(url).toHaveLength(2_040)
    expect(rowTexts).toHaveLength(11)
    expect(rowTexts.at(-1)).toHaveLength(cols)
    expect(
      openHttpLinkAtBufferPosition(buffer, { x: 10, y: 1 }, cols, {
        worktreeId: 'wt-1',
        modifierHeld: true
      })
    ).toBe(true)
    expect(openUrlMock).toHaveBeenCalledOnce()
    expect(openUrlMock).toHaveBeenCalledWith(url)
  })
})
