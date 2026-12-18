import { exceedsMarkdownRichModeSizeLimit } from '../../markdown/render-mode/markdown-rich-size-limit'
import {
  findMarkdownReadingPosition,
  recordMarkdownReadingPosition,
  type MarkdownReadingPosition
} from './markdown-preview-reading-position'

export type MarkdownDomReadingPosition = { position: MarkdownReadingPosition; offset: number }

function sourceBlocks(body: HTMLElement, content: string) {
  const lines = content.split(/\r\n?|\n/)
  const blocks: { element: HTMLElement; source: string }[] = []
  for (const element of body.querySelectorAll<HTMLElement>('[data-source-line]')) {
    // Lists and code wrap their source element. Skip nested ranges to keep block bottoms ordered.
    if (blocks.at(-1)?.element.contains(element)) {
      continue
    }
    const start = Number(element.dataset.sourceLine) - 1
    const end = Number(element.dataset.sourceEndLine)
    // Repeated table headers and opening fences need the entire source block.
    const source = end > start + 1 ? lines.slice(start, end).join('\n') : lines[start]
    blocks.push({ element, source })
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
    exceedsMarkdownRichModeSizeLimit(previous) ||
    exceedsMarkdownRichModeSizeLimit(next)
  ) {
    return null
  }
  const top = root.getBoundingClientRect().top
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
