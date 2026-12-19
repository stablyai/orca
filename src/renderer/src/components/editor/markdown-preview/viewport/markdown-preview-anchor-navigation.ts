import { elementScroll, type Virtualizer } from '@tanstack/react-virtual'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { supersedeVirtualizedScrollAnchorRestore } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { MARKDOWN_PREVIEW_HTML_ID_PREFIX } from '../render-tree/markdown-preview-plugins'

export function getMarkdownPreviewAnchorScrollTop(
  container: Pick<HTMLElement, 'getBoundingClientRect' | 'scrollTop'>,
  target: Pick<HTMLElement, 'getBoundingClientRect'>,
  align: 'start' | 'center' = 'start'
): number {
  const viewport = container.getBoundingClientRect()
  const bounds = target.getBoundingClientRect()
  const offset = align === 'center' ? (viewport.height - bounds.height) / 2 : 12
  return Math.max(0, bounds.top - viewport.top + container.scrollTop - offset)
}

export function decodeMarkdownPreviewAnchor(rawAnchor: string): string {
  try {
    return decodeURIComponent(rawAnchor)
  } catch {
    return rawAnchor
  }
}

// Heading slugs beat sanitizer-prefixed ids; the raw spelling finds percent-encoded footnote ids.
function getMarkdownPreviewAnchorCandidates(rawAnchor: string): string[] {
  const spellings = [...new Set([decodeMarkdownPreviewAnchor(rawAnchor), rawAnchor])]
  // The sanitizer always adds one prefix, including when the authored id already has it.
  return [...spellings, ...spellings.map((id) => `${MARKDOWN_PREVIEW_HTML_ID_PREFIX}${id}`)]
}

export function resolveMarkdownPreviewAnchorId(
  rawAnchor: string,
  hasId: (id: string) => boolean
): string | null {
  return getMarkdownPreviewAnchorCandidates(rawAnchor).find((id) => hasId(id)) ?? null
}

// HTML scrolls to the document top for "#", and for "#top" when no element has that id.
export function isMarkdownPreviewTopAnchor(rawAnchor: string): boolean {
  return rawAnchor === '' || decodeMarkdownPreviewAnchor(rawAnchor).toLowerCase() === 'top'
}

export function scrollMarkdownPreviewToTopAnchor(
  container: HTMLElement | null,
  rawAnchor: string
): boolean {
  if (!container || !isMarkdownPreviewTopAnchor(rawAnchor)) {
    return false
  }
  // Why: the large preview would otherwise restore its saved scroll anchor over this jump.
  supersedeVirtualizedScrollAnchorRestore(container, 0)
  container.scrollTo({ top: 0 })
  return true
}

export function findMarkdownPreviewAnchorElement(
  root: ParentNode,
  rawAnchor: string
): HTMLElement | null {
  const elements = new Map<string, HTMLElement>()
  for (const node of root.querySelectorAll<HTMLElement>('[id]')) {
    if (!elements.has(node.id)) {
      elements.set(node.id, node)
    }
  }
  const id = resolveMarkdownPreviewAnchorId(rawAnchor, (candidate) => elements.has(candidate))
  return id === null ? null : (elements.get(id) ?? null)
}

export function scrollMarkdownPreviewVirtualizer(
  offset: number,
  options: { adjustments?: number; behavior?: ScrollBehavior },
  instance: Virtualizer<HTMLDivElement, HTMLDivElement>,
  marks: ProgrammaticScrollMarks
): void {
  const element = instance.scrollElement
  const previous = element?.scrollTop
  elementScroll(offset, options, instance)
  const landing = element?.scrollTop
  if (landing !== undefined && landing !== previous) {
    marks.mark(landing)
  }
}

export function scrollMarkdownPreviewTo(
  container: HTMLDivElement,
  top: number,
  marks: ProgrammaticScrollMarks
): void {
  const previous = container.scrollTop
  container.scrollTo({ top })
  if (container.scrollTop !== previous) {
    marks.mark(container.scrollTop)
  }
}
