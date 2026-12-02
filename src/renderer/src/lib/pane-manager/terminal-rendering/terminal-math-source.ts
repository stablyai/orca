export type MathCell = { getChars(): string; getWidth(): number; isItalic?(): boolean | number }
type MathLine<Cell extends MathCell> = {
  readonly length: number
  readonly isWrapped: boolean
  getCell(col: number, cell?: Cell): Cell | undefined
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string
}
export type MathBuffer<Cell extends MathCell> = {
  readonly length: number
  getLine(row: number): MathLine<Cell> | undefined
  getNullCell?(): Cell
}

const BOX_RAILS = '│┃┆┇┊┋▎▌'
export const TERMINAL_TABLE_RAILS = '│┃┆┇┊┋'
const TABLE_RAIL = /[│┃┆┇┊┋]/g

function tableRails(text: string, columns: number[], contentStart: number) {
  let rails: { column: number; after: number; offset: number }[] | undefined
  TABLE_RAIL.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TABLE_RAIL.exec(text))) {
    ;(rails ??= []).push({
      column: columns[match.index],
      after: columns[match.index + 1],
      offset: match.index - contentStart
    })
  }
  return rails
}

function frameContent(text: string, isWrapped: boolean) {
  const leftPattern = isWrapped ? /^ *[│┃┆┇┊┋▎▌] ?/ : /^ *(?:[│┃┆┇┊┋▎▌]|>(?= |$)) ?/
  const left = leftPattern.exec(text)?.[0] ?? ''
  const right = text.trimEnd().length - 1
  const rightChar = text[right]
  const rightRail =
    right >= left.length &&
    (BOX_RAILS.includes(rightChar) ||
      (rightChar === '>' && left.includes('>') && text.slice(right - 2, right) === '  '))
  return {
    start: left.length,
    end: rightRail ? right : text.length,
    leftRail: left.trim(),
    rightRail: rightRail ? rightChar : ''
  }
}

function mayOpenMathContext<Cell extends MathCell>(
  line: MathLine<Cell>,
  columnLimit: number,
  cell: Cell | undefined
): boolean {
  let sawRail = false
  for (let col = 0; col < columnLimit; col++) {
    const char = line.getCell(col, cell)?.getChars()
    if (!char || char === ' ') {
      continue
    }
    if (!sawRail && (BOX_RAILS.includes(char) || char === '>')) {
      sawRail = true
      continue
    }
    return char === '`' || char === '~' || char === '@'
  }
  return false
}

export function readMathContextCandidate<Cell extends MathCell>(
  line: MathLine<Cell> | undefined,
  cols: number,
  cell: Cell | undefined,
  insideDiff: boolean
): string | undefined {
  if (!line || line.isWrapped) {
    return
  }
  const columnLimit = Math.min(cols, line.length)
  if (!insideDiff && !mayOpenMathContext(line, columnLimit, cell)) {
    return
  }
  const text = line.translateToString(!insideDiff, 0, columnLimit)
  const { start, end } = frameContent(text, false)
  return text.slice(start, end)
}

function readMathRow<Cell extends MathCell>(
  line: MathLine<Cell>,
  cols: number,
  cell: Cell | undefined
) {
  let text = ''
  let textEnd = 0
  let endCol = 0
  const columns: number[] = []
  const columnLimit = Math.min(cols, line.length)
  for (let col = 0; col < columnLimit; col++) {
    const current = line.getCell(col, cell)
    const width = current?.getWidth() ?? 1
    if (width === 0) {
      continue
    }
    const chars = current?.getChars() ?? ''
    text += chars || ' '
    for (let i = 0; i < Math.max(1, chars.length); i++) {
      columns.push(col)
    }
    if (chars) {
      textEnd = text.length
      endCol = Math.min(cols, col + width)
    }
  }
  // An unprinted cell at a soft-wrap boundary can be the padding before a wide glyph.
  text = text.slice(0, textEnd)
  columns[textEnd] = endCol
  const { start, end, leftRail, rightRail } = frameContent(text, line.isWrapped)
  const content = rightRail ? text.slice(start, end).trimEnd() : text.slice(start)
  return {
    text: content,
    columns: columns.slice(start, start + content.length + 1),
    contentStartCol: columns[start],
    contentEndCol: rightRail ? columns[end] : cols,
    firstNonSpace: content.search(/\S/),
    textEnd: content.trimEnd().length,
    isWrapped: line.isWrapped,
    leftRail,
    rightRail,
    rails: tableRails(text, columns, start)
  }
}

export function readMathSource<Cell extends MathCell>(
  buffer: MathBuffer<Cell>,
  startRow: number,
  endRow: number,
  cols: number
) {
  const chunks: string[] = []
  const rowByOffset: number[] = []
  const rows: (ReturnType<typeof readMathRow<Cell>> & { bufferRow: number; offset: number })[] = []
  let offset = 0
  const cell = buffer.getNullCell?.()
  for (let bufferRow = startRow; bufferRow < endRow; bufferRow++) {
    const line = buffer.getLine(bufferRow)
    if (!line) {
      break
    }
    if (rows.length && !line.isWrapped) {
      chunks.push('\n')
      offset++
    }
    const row = readMathRow(line, cols, cell)
    const end = offset + row.text.length
    rowByOffset.length = end
    rowByOffset.fill(rows.length, offset, end)
    rows.push({ ...row, bufferRow, offset })
    chunks.push(row.text)
    offset = end
  }
  return { text: chunks.join(''), rows, rowByOffset }
}

export type MathSource = ReturnType<typeof readMathSource>

export type ItalicAt = (offset: number) => boolean | undefined

export function readMathItalic<Cell extends MathCell>(
  source: MathSource,
  buffer: MathBuffer<Cell>
): ItalicAt {
  const cell = buffer.getNullCell?.()
  let rowIndex = -1
  let line: MathLine<Cell> | undefined
  return (offset) => {
    const index = source.rowByOffset[offset]
    if (index === undefined) {
      return
    }
    const row = source.rows[index]
    if (rowIndex !== index) {
      rowIndex = index
      line = buffer.getLine(row.bufferRow)
    }
    return Boolean(line?.getCell(row.columns[offset - row.offset], cell)?.isItalic?.())
  }
}

function isSubscriptBoundary(tex: string, index: number): boolean {
  const next = tex[index] ?? ''
  return (
    /[A-Za-z0-9)\]}]/.test(tex[index - 1] ?? '') &&
    (/[A-Za-z0-9{]/.test(next) || (next === '\\' && /[A-Za-z]/.test(tex[index + 1] ?? '')))
  )
}

export function restoreItalicSubscripts(tex: string, offset: number, italicAt: ItalicAt): string {
  let previous: boolean | undefined
  let restored = ''
  let copied = 0
  for (let i = 0; i < tex.length; i++) {
    const italic = italicAt(offset + i)
    if (italic === undefined) {
      continue
    }
    // agy can italicize across delimiters when Markdown consumes a pair of underscores.
    if (previous !== undefined && italic !== previous && isSubscriptBoundary(tex, i)) {
      restored += `${tex.slice(copied, i)}_`
      copied = i
    }
    previous = italic
  }
  return restored ? restored + tex.slice(copied) : tex
}
