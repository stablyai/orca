import type { MobileFilePreviewBlocks } from './mobile-file-preview-blocks'

type HeightChanges = {
  delta: number
  left?: HeightChanges
  right?: HeightChanges
}

export class MobileFilePreviewBlockHeights {
  constructor(
    private readonly prefix: readonly number[],
    private readonly changes?: HeightChanges
  ) {}

  get length(): number {
    return this.prefix.length - 1
  }

  offset(index: number): number {
    return this.prefix[index] + deltaBefore(this.changes, index, 0, this.length)
  }

  measure(index: number, height: number): MobileFilePreviewBlockHeights {
    if (Math.abs(this.offset(index + 1) - this.offset(index) - height) < 0.5) {
      return this
    }
    const delta = height - (this.prefix[index + 1] - this.prefix[index])
    return new MobileFilePreviewBlockHeights(
      this.prefix,
      changeHeight(this.changes, index, delta, 0, this.length)
    )
  }

  blockAt(top: number): number {
    let start = 0
    let end = this.length
    let delta = 0
    let changes = this.changes
    while (end - start > 1) {
      const middle = Math.floor((start + end) / 2)
      const leftDelta = changes?.left?.delta ?? 0
      if (this.prefix[middle] + delta + leftDelta <= top) {
        delta += leftDelta
        start = middle
        changes = changes?.right
      } else {
        end = middle
        changes = changes?.left
      }
    }
    return start
  }
}

function changeHeight(
  node: HeightChanges | undefined,
  index: number,
  delta: number,
  start: number,
  end: number
): HeightChanges {
  if (end - start === 1) {
    return { delta }
  }
  const middle = Math.floor((start + end) / 2)
  const left = index < middle ? changeHeight(node?.left, index, delta, start, middle) : node?.left
  const right = index >= middle ? changeHeight(node?.right, index, delta, middle, end) : node?.right
  return { delta: (left?.delta ?? 0) + (right?.delta ?? 0), left, right }
}

function deltaBefore(
  node: HeightChanges | undefined,
  index: number,
  start: number,
  end: number
): number {
  if (!node || index <= start) {
    return 0
  }
  if (index >= end) {
    return node.delta
  }
  const middle = Math.floor((start + end) / 2)
  return index <= middle
    ? deltaBefore(node.left, index, start, middle)
    : (node.left?.delta ?? 0) + deltaBefore(node.right, index, middle, end)
}

export function estimateMobileFilePreviewBlockHeights(
  { blocks, text }: MobileFilePreviewBlocks,
  columns: number,
  rowHeight: number
): MobileFilePreviewBlockHeights {
  const prefix = [0]
  let height = 0
  for (const { start, end, lineCount } of blocks) {
    let cursor = start
    for (let line = 1; line <= lineCount; line++) {
      const lineEnd = line === lineCount ? end : text.indexOf('\n', cursor)
      height += Math.max(1, Math.ceil((lineEnd - cursor) / columns)) * rowHeight
      cursor = lineEnd + 1
    }
    prefix.push(height)
  }
  return new MobileFilePreviewBlockHeights(prefix)
}

export function restoreMobileFilePreviewBlockOffset(
  previous: MobileFilePreviewBlockHeights,
  next: MobileFilePreviewBlockHeights,
  top: number,
  rowHeight = 0
): number {
  const block = previous.blockAt(top)
  const start = next.offset(block)
  const blockHeight = next.offset(block + 1) - start
  const oldDistance = Math.max(0, top - previous.offset(block))
  const distance = oldDistance < blockHeight ? oldDistance : Math.max(0, blockHeight - rowHeight)
  return start + distance
}
