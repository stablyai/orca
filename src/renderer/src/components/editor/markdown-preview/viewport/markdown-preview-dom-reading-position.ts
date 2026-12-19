import { exceedsMarkdownRichModeRenderLimit } from '../../markdown/render-mode/markdown-rich-size-limit'
import {
  findMarkdownReadingPosition,
  recordMarkdownReadingPosition,
  type MarkdownReadingPosition
} from './markdown-preview-reading-position'

export type MarkdownDomReadingPosition =
  | { position: MarkdownReadingPosition; offset: number }
  | { line: number; endLine: number; offset: number }

function lineOffset(text: string, line: number, offset = 0): number {
  for (let i = 1; i < line; i++) {
    offset = text.indexOf('\n', offset) + 1
    if (!offset) {
      return text.length
    }
  }
  return offset
}

// A unique, intact source range can be relocated before React replaces the DOM.
function relocateBlock(
  element: HTMLElement,
  previous: string,
  next: string,
  offset: number
): MarkdownDomReadingPosition | null {
  const start = Number(element.dataset.sourceLine)
  const end = Number(element.dataset.sourceEndLine)
  if (!start || !(end >= start) || previous.includes('\r') || next.includes('\r')) {
    return null
  }
  const from = lineOffset(previous, start)
  const to = previous.indexOf('\n', lineOffset(previous, end - start + 1, from))
  const source = previous.slice(from, to === -1 ? undefined : to)
  if (!source || previous.indexOf(source) !== from || previous.includes(source, from + 1)) {
    return null
  }
  const match = next.indexOf(source)
  if (
    match === -1 ||
    next.includes(source, match + 1) ||
    (match > 0 && next[match - 1] !== '\n') ||
    (match + source.length < next.length && next[match + source.length] !== '\n')
  ) {
    return null
  }
  let line = 1
  for (let i = next.indexOf('\n'); i >= 0 && i < match; i = next.indexOf('\n', i + 1)) {
    line++
  }
  return { line, endLine: line + end - start, offset }
}

function firstChildWhere(
  body: HTMLElement,
  matches: (element: HTMLElement) => boolean
): HTMLElement | null {
  const children = body.children
  let low = 0
  let high = children.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const child = children[mid]
    if (!(child instanceof HTMLElement) || !child.dataset.sourceLine) {
      return null
    }
    if (matches(child)) {
      high = mid
    } else {
      low = mid + 1
    }
  }
  const child = children[low]
  return child instanceof HTMLElement ? child : null
}

function sourceBlocks(body: HTMLElement, content: string) {
  const lines = content.split(/\r\n?|\n/)
  const blocks: { element: HTMLElement; source: string }[] = []
  let outer: HTMLElement | undefined
  const elements = body.querySelectorAll<HTMLElement>('[data-source-line]')
  for (let i = 0; i < elements.length; i++) {
    const element = elements[i]
    // Lists and code wrap their source element. Skip nested ranges to keep block bottoms ordered.
    if (outer?.contains(element)) {
      continue
    }
    const start = Number(element.dataset.sourceLine) - 1
    const end = Number(element.dataset.sourceEndLine)
    // Repeated table headers and opening fences need the entire source block.
    const source = end > start + 1 ? lines.slice(start, end).join('\n') : lines[start]
    blocks.push({ element, source })
    outer = element
  }
  return blocks
}

const blockSource = (block: { source: string }): string => block.source

export function readMarkdownDomPosition(
  root: HTMLElement | null,
  body: HTMLElement | null,
  previous: string,
  next: string
): MarkdownDomReadingPosition | null {
  if (
    !root ||
    !body ||
    root.scrollTop <= 0 ||
    !root.clientHeight ||
    exceedsMarkdownRichModeRenderLimit(previous) ||
    exceedsMarkdownRichModeRenderLimit(next)
  ) {
    return null
  }
  const top = root.getBoundingClientRect().top
  const visible = firstChildWhere(body, (child) => child.getBoundingClientRect().bottom > top)
  if (visible) {
    const offset = top - visible.getBoundingClientRect().top
    if (offset > -root.clientHeight) {
      const reading = relocateBlock(visible, previous, next, offset)
      if (reading) {
        return reading
      }
    }
  }
  const blocks = sourceBlocks(body, previous)
  let low = 0
  let high = blocks.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (blocks[mid].element.getBoundingClientRect().bottom <= top) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  const position = recordMarkdownReadingPosition(blocks, low, blockSource)
  if (!position) {
    return null
  }
  const offset = top - blocks[low].element.getBoundingClientRect().top
  return offset > -root.clientHeight ? { position, offset } : null
}

export function markdownDomScrollTarget(
  root: HTMLElement,
  body: HTMLElement | null,
  content: string,
  reading: MarkdownDomReadingPosition | null
): number | undefined {
  if (!body || !reading) {
    return undefined
  }
  if ('line' in reading) {
    const candidate = firstChildWhere(
      body,
      (child) => Number(child.dataset.sourceLine) >= reading.line
    )
    const block =
      candidate ?? body.querySelector<HTMLElement>(`[data-source-line="${reading.line}"]`)
    if (
      !block ||
      Number(block.dataset.sourceLine) !== reading.line ||
      Number(block.dataset.sourceEndLine) !== reading.endLine
    ) {
      return undefined
    }
    return (
      root.scrollTop +
      block.getBoundingClientRect().top -
      root.getBoundingClientRect().top +
      reading.offset
    )
  }
  const blocks = sourceBlocks(body, content)
  const index = findMarkdownReadingPosition(blocks, reading.position, blockSource)
  if (index === null) {
    return undefined
  }
  const block = blocks[index].element
  return (
    root.scrollTop +
    block.getBoundingClientRect().top -
    root.getBoundingClientRect().top +
    reading.offset
  )
}
