import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type { KeybindingOverrides } from '../../../../../../shared/keybindings/types'

export function isMarkdownPreviewAddReviewNoteShortcut(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides
): boolean {
  return keybindingMatchesAction('editor.addReviewNote', event, platform, keybindings)
}

function closestAnnotationBlock(node: Node | null, root: HTMLElement): Element | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null)
  const block = element?.closest('[data-annotation-block-key]') ?? null
  return block && root.contains(block) ? block : null
}

/** The selected text when the selection lies wholly in `block`'s document text, so a note quotes it, not the whole block. */
export function getMarkdownAnnotationSelectedText(
  block: Element,
  selection: Selection | null
): string | undefined {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return undefined
  }
  const range = selection.getRangeAt(0)
  if (!block.contains(range.startContainer) || !block.contains(range.endContainer)) {
    return undefined
  }
  // Note cards render inside blocks, including nested ones; their text must never become a quote.
  for (const controls of block.querySelectorAll('.markdown-annotation-controls')) {
    if (range.intersectsNode(controls)) {
      return undefined
    }
  }
  return selection.toString().trim() || undefined
}

/** Choose the composer’s annotation block from a noncollapsed selection within this preview. */
function getMarkdownAnnotationSelectionTarget(
  root: HTMLElement,
  selection: Selection | null
): { blockKey: string; selectedText: string | undefined } | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null
  }
  // For multi-block selections, prefer the anchor block, then the focus block.
  const block =
    closestAnnotationBlock(selection.anchorNode, root) ??
    closestAnnotationBlock(selection.focusNode, root)
  const blockKey = block?.getAttribute('data-annotation-block-key')
  if (!block || !blockKey) {
    return null
  }
  return { blockKey, selectedText: getMarkdownAnnotationSelectedText(block, selection) }
}

export function previewHasAnnotationBlockKey(root: HTMLElement, blockKey: string): boolean {
  if (
    root.querySelector('[data-annotation-draft-key]')?.getAttribute('data-annotation-draft-key') ===
    blockKey
  ) {
    return true
  }
  // Compare attributes to avoid CSS.escape, which some test environments lack.
  for (const block of root.querySelectorAll('[data-annotation-block-key]')) {
    if (block.getAttribute('data-annotation-block-key') === blockKey) {
      return true
    }
  }
  return false
}

export type MarkdownPreviewAddReviewNoteKeyResult =
  | { action: 'ignore' }
  | { action: 'consume' }
  | { action: 'open'; blockKey: string; selectedText: string | undefined }
  | { action: 'clear-stale-and-ignore' }

export function resolveMarkdownPreviewAddReviewNoteKey(options: {
  event: Pick<
    KeyboardEvent,
    'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat'
  >
  platform: NodeJS.Platform
  keybindings?: KeybindingOverrides
  targetInsidePreview: boolean
  markdownAnnotationsEnabled: boolean
  activeAnnotationBlockKey: string | null
  root: HTMLElement
  selection: Selection | null
  openFocusedBlock?: () => MarkdownPreviewAddReviewNoteKeyResult
}): MarkdownPreviewAddReviewNoteKeyResult {
  const {
    event,
    platform,
    keybindings,
    targetInsidePreview,
    markdownAnnotationsEnabled,
    activeAnnotationBlockKey,
    root,
    selection
  } = options

  if (
    !isMarkdownPreviewAddReviewNoteShortcut(event, platform, keybindings) ||
    !targetInsidePreview ||
    !markdownAnnotationsEnabled
  ) {
    return { action: 'ignore' }
  }

  // Content renumbering can leave a stale key; only mounted composers should consume the chord.
  if (activeAnnotationBlockKey && previewHasAnnotationBlockKey(root, activeAnnotationBlockKey)) {
    return { action: 'consume' }
  }

  if (!event.repeat) {
    const target = getMarkdownAnnotationSelectionTarget(root, selection)
    if (target) {
      return { action: 'open', ...target }
    }
    if ((!selection || selection.isCollapsed) && options.openFocusedBlock) {
      const focused = options.openFocusedBlock()
      if (focused.action !== 'ignore') {
        return focused
      }
    }
  }
  return activeAnnotationBlockKey ? { action: 'clear-stale-and-ignore' } : { action: 'ignore' }
}
