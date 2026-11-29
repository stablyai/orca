import type { MobileFilePreviewBlocks } from './mobile-file-preview-blocks'

type PreviewEndpoint =
  | { kind: 'source'; offset: number }
  | { kind: 'note'; offset: number; text: string }

export function previewBlockElementOf(root: HTMLElement, node: Node | null): HTMLElement | null {
  const element = node instanceof Element ? node : node?.parentElement
  const block = element?.closest<HTMLElement>('[data-source-block]')
  return block && root.contains(block) ? block : null
}

export function previewTrackElementOf(root: HTMLElement): HTMLElement | null {
  const candidate = root.querySelector('[data-source-track]')
  return candidate instanceof HTMLElement ? candidate : null
}

function previewNoteElementOf(root: HTMLElement): HTMLElement | null {
  const candidate = root.querySelector('[data-source-note]')
  return candidate instanceof HTMLElement ? candidate : null
}

function textOffsetWithin(container: HTMLElement, node: Node, count: number): number {
  const range = container.ownerDocument.createRange()
  range.selectNodeContents(container)
  range.setEnd(node, count)
  return range.toString().length
}

function resolveEndpoint(
  root: HTMLElement,
  track: HTMLElement | null,
  note: HTMLElement | null,
  { blocks, text }: MobileFilePreviewBlocks,
  node: Node,
  count: number
): PreviewEndpoint | null {
  if (!root.contains(node)) {
    return null
  }
  const block = previewBlockElementOf(root, node)
  if (block) {
    const index = Number(block.dataset.sourceBlock)
    const entry = blocks[index]
    if (!entry) {
      return null
    }
    return {
      kind: 'source',
      offset: Math.min(entry.end, entry.start + textOffsetWithin(block, node, count))
    }
  }
  if (note?.contains(node)) {
    const noteText = note.textContent ?? ''
    return {
      kind: 'note',
      offset: Math.min(noteText.length, textOffsetWithin(note, node, count)),
      text: noteText
    }
  }
  if (!track) {
    return null
  }
  const doc = root.ownerDocument
  const point = doc.createRange()
  point.setStart(node, count)
  point.collapse(true)

  if (note) {
    const noteStart = doc.createRange()
    noteStart.selectNodeContents(note)
    noteStart.collapse(true)
    if (point.compareBoundaryPoints(Range.START_TO_START, noteStart) <= 0) {
      return { kind: 'note', offset: 0, text: note.textContent ?? '' }
    }
  }

  const trackStart = doc.createRange()
  trackStart.selectNodeContents(track)
  trackStart.collapse(true)
  if (point.compareBoundaryPoints(Range.START_TO_START, trackStart) <= 0) {
    return { kind: 'source', offset: 0 }
  }

  const trackEnd = doc.createRange()
  trackEnd.selectNodeContents(track)
  trackEnd.collapse(false)
  if (point.compareBoundaryPoints(Range.START_TO_START, trackEnd) >= 0) {
    return { kind: 'source', offset: text.length }
  }

  const mounted = [...track.querySelectorAll('[data-source-block]')]
    .filter((candidate): candidate is HTMLElement => candidate instanceof HTMLElement)
    .sort((left, right) => Number(left.dataset.sourceBlock) - Number(right.dataset.sourceBlock))

  for (const candidate of mounted) {
    const entry = blocks[Number(candidate.dataset.sourceBlock)]
    if (!entry) {
      continue
    }
    const candidateStart = doc.createRange()
    candidateStart.selectNodeContents(candidate)
    candidateStart.collapse(true)
    if (point.compareBoundaryPoints(Range.START_TO_START, candidateStart) <= 0) {
      return { kind: 'source', offset: entry.start }
    }
  }
  return { kind: 'source', offset: text.length }
}

export function selectionIntersectsPreviewSource(
  root: HTMLElement,
  selection: Selection | null
): boolean {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return false
  }
  const track = previewTrackElementOf(root) ?? root
  const range = selection.getRangeAt(0)
  return (
    track.contains(range.startContainer) ||
    track.contains(range.endContainer) ||
    (range.startContainer.contains(track) && range.endContainer.contains(track)) ||
    range.intersectsNode(track)
  )
}

export function reconstructMobileFilePreviewSelectionText(
  root: HTMLElement,
  source: MobileFilePreviewBlocks,
  selection: Selection | null
): string | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null
  }
  const range = selection.getRangeAt(0)
  const track = previewTrackElementOf(root)
  const note = previewNoteElementOf(root)
  const start = resolveEndpoint(root, track, note, source, range.startContainer, range.startOffset)
  const end = resolveEndpoint(root, track, note, source, range.endContainer, range.endOffset)
  if (!start || !end) {
    return null
  }
  if (start.kind === 'note' && end.kind === 'note') {
    return null
  }
  if (start.kind === 'source' && end.kind === 'source') {
    return source.text.slice(start.offset, end.offset)
  }
  if (start.kind === 'note' && end.kind === 'source') {
    const noteSlice = start.text.slice(start.offset)
    const sourceSlice = source.text.slice(0, end.offset)
    return noteSlice.length > 0 && sourceSlice.length > 0
      ? `${noteSlice}\n${sourceSlice}`
      : noteSlice + sourceSlice
  }
  return null
}
