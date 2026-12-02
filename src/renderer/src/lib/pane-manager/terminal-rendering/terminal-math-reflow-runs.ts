import type { IBuffer, IBufferCell, IBufferLine } from '@xterm/xterm'
import type { InlineMathBlock } from './terminal-math-inline-layout'
import type { MathBox } from './terminal-math-overlay-layout'
import type { TerminalMathMatch, TerminalMathSpan } from './terminal-math-projection'

export type InlineMathColors = {
  foreground?: string
  background?: string
  ansi?: readonly { css: string }[]
  brightBold: boolean
}

export type InlineTextStyle = {
  foreground?: string
  background?: string
  bold?: true
  italic?: true
  underline?: true
  strike?: true
  invisible?: true
}

export type InlineMathPart = { text: string; tex?: string; style?: InlineTextStyle }
export type InlineMathPlacement = { box: MathBox; parts: InlineMathPart[] }

function cellColor(
  cell: IBufferCell,
  fg: boolean,
  colors: InlineMathColors,
  bright: boolean
): string | undefined {
  const value = fg ? cell.getFgColor() : cell.getBgColor()
  if (fg ? cell.isFgRGB() : cell.isBgRGB()) {
    return `#${value.toString(16).padStart(6, '0')}`
  }
  if (fg ? cell.isFgPalette() : cell.isBgPalette()) {
    return colors.ansi?.[bright && value < 8 ? value + 8 : value]?.css
  }
  return undefined
}

function textStyle(
  cell: IBufferCell | undefined,
  colors: InlineMathColors
): InlineTextStyle | undefined {
  if (!cell || cell.isAttributeDefault()) {
    return
  }
  const inverse = Boolean(cell.isInverse())
  const bold = Boolean(cell.isBold())
  const foreground =
    cellColor(cell, !inverse, colors, bold && colors.brightBold) ??
    (inverse ? (colors.background ?? 'var(--background)') : undefined)
  const background =
    cellColor(cell, inverse, colors, false) ??
    (inverse ? (colors.foreground ?? 'var(--foreground)') : undefined)
  return {
    foreground: cell.isDim()
      ? `color-mix(in srgb, ${foreground ?? colors.foreground ?? 'var(--foreground)'} 50%, transparent)`
      : foreground,
    background,
    ...(bold ? { bold: true } : {}),
    ...(cell.isItalic() ? { italic: true } : {}),
    ...(cell.isUnderline() ? { underline: true } : {}),
    ...(cell.isStrikethrough() ? { strike: true } : {}),
    ...(cell.isInvisible() ? { invisible: true } : {})
  }
}

function trimmedRight(
  line: IBufferLine,
  left: number,
  right: number,
  retainSpaces: boolean,
  scratch: IBufferCell
): number {
  for (let col = Math.min(line.length, right) - 1; col >= left; col--) {
    const cell = line.getCell(col, scratch)
    if (
      cell &&
      (cell.getWidth() === 0 ||
        !cell.isAttributeDefault() ||
        (cell.getChars() && (retainSpaces || cell.getChars() !== ' ')))
    ) {
      return col + 1
    }
  }
  return left
}

function firstUnpadded(
  line: IBufferLine,
  left: number,
  right: number,
  scratch: IBufferCell
): number {
  let start = left
  while (start < right) {
    const cell = line.getCell(start, scratch)
    if (cell && (!cell.isAttributeDefault() || (cell.getChars() && cell.getChars() !== ' '))) {
      break
    }
    start++
  }
  return start
}

function appendText(
  parts: InlineMathPart[],
  line: IBufferLine,
  from: number,
  to: number,
  colors: InlineMathColors,
  scratch: IBufferCell,
  previous: IBufferCell
): void {
  let run: InlineMathPart | undefined
  for (let col = from; col < to; col++) {
    const cell = line.getCell(col, scratch)
    if (!cell || !cell.getWidth()) {
      continue
    }
    if (!run || !cell.attributesEquals(previous)) {
      line.getCell(col, previous)
      run = { text: '', style: textStyle(cell, colors) }
      parts.push(run)
    }
    run.text += cell.getChars() || ' '
  }
}

type MathOccurrence = { match: TerminalMathMatch; span: TerminalMathSpan; first: boolean }

export function readInlineMathPlacement(
  buffer: IBuffer,
  block: InlineMathBlock,
  colors: InlineMathColors
): InlineMathPlacement | undefined {
  const { region, table, matches } = block
  const occurrences = new Map<number, MathOccurrence[]>()
  for (const match of matches) {
    match.spans.forEach((span, i) => {
      const row = occurrences.get(span.bufferRow) ?? []
      row.push({ match, span, first: i === 0 })
      occurrences.set(span.bufferRow, row)
    })
  }
  const scratch = buffer.getNullCell()
  const previous = buffer.getNullCell()
  const parts: InlineMathPart[] = []
  for (let row = region.top; row < region.bottom; row++) {
    const line = buffer.getLine(row)
    if (!line) {
      return
    }
    const slices = occurrences.get(row)?.sort((a, b) => a.span.startCol - b.span.startCol) ?? []
    const end = trimmedRight(
      line,
      region.left,
      region.right,
      !table && row + 1 < region.bottom && Boolean(buffer.getLine(row + 1)?.isWrapped),
      scratch
    )
    const continuation = row > region.top && (table || !line.isWrapped)
    let from = continuation ? firstUnpadded(line, region.left, end, scratch) : region.left
    if (
      continuation &&
      from < end &&
      (slices[0]?.first !== false || slices[0].span.startCol > from)
    ) {
      parts.push({ text: ' ' })
    }
    for (const { match, span, first } of slices) {
      if (span.startCol < from || span.endCol > end) {
        return
      }
      appendText(parts, line, from, span.startCol, colors, scratch, previous)
      if (first) {
        const raw = match.spans
          .map((part, i) => {
            const source = buffer.getLine(part.bufferRow)
            const space = i > 0 && (table || !source?.isWrapped) ? ' ' : ''
            return space + (source?.translateToString(false, part.startCol, part.endCol) ?? '')
          })
          .join('')
        parts.push({
          tex: match.tex,
          text: raw,
          style: textStyle(line.getCell(span.startCol, scratch), colors)
        })
      }
      from = span.endCol
    }
    appendText(parts, line, from, end, colors, scratch, previous)
  }
  return { box: { ...region, contentEndCol: region.right }, parts }
}
