import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { KeybindingOverrides } from '#shared/keybindings/types'
import {
  createDomTextSearchHighlights,
  appendTextSearchRanges,
  type DomTextSearchInstance
} from '@/lib/text-search/dom-text-search-highlights'
import { isTextSearchQueryTooLarge } from '#shared/text-search/text-match-ranges'
import { collectMarkdownPreviewTextRuns } from './markdown-preview-text-runs'

export function isMarkdownPreviewFindShortcut(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides
): boolean {
  return keybindingMatchesAction('editor.find', event, platform, keybindings)
}

export function isMarkdownPreviewReplaceShortcut(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides
): boolean {
  return keybindingMatchesAction('editor.replace', event, platform, keybindings)
}

// Paint CSS highlights without mutating React-owned DOM; names must match markdown-preview.css selectors.
const previewHighlights = createDomTextSearchHighlights({
  match: 'markdown-preview-search-match',
  active: 'markdown-preview-search-active-match'
})

/** Per-preview identity for the highlight maps; only compared by reference. */
export type MarkdownPreviewSearchInstance = DomTextSearchInstance

const DOCUMENT_CONTROLS =
  '.markdown-annotation-controls,[data-orca-export-hide],.code-block-copy-btn,.mermaid-block'

export function clearMarkdownPreviewSearchHighlights(
  instanceId: MarkdownPreviewSearchInstance
): void {
  previewHighlights.clear(instanceId)
}

export function applyMarkdownPreviewSearchHighlights(
  instanceId: MarkdownPreviewSearchInstance,
  root: HTMLElement,
  query: string,
  options: { documentOnly?: boolean } = {}
): Range[] {
  const ranges: Range[] = []
  if (query && !isTextSearchQueryTooLarge(query)) {
    collectMarkdownPreviewTextRuns<Node, Text>(
      root,
      (node) => {
        if (node instanceof Text) {
          return { text: node }
        }
        if (
          !(node instanceof HTMLElement) ||
          node.classList.contains('katex-mathml') ||
          (options.documentOnly && node.matches(DOCUMENT_CONTROLS))
        ) {
          return null
        }
        return { tag: node.localName, children: node.childNodes }
      },
      (nodes) =>
        appendTextSearchRanges(nodes, query, ranges, { matchOptions: { foldFinalSigma: true } })
    )
  }
  previewHighlights.setMatches(instanceId, ranges)
  return ranges
}

export function setActiveMarkdownPreviewSearchMatch(
  instanceId: MarkdownPreviewSearchInstance,
  matches: readonly Range[],
  activeIndex: number
): void {
  previewHighlights.setActive(instanceId, activeIndex >= 0 ? matches[activeIndex] : undefined)
}
