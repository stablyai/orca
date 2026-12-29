const POINTER_DRAGGING_ATTR = 'data-worktree-sidebar-pointer-dragging'
const POINTER_DRAG_PREVIEW_ATTR = 'data-worktree-sidebar-drag-preview'
const POINTER_DRAG_COUNT_ATTR = 'data-worktree-sidebar-drag-count'

const INTERACTIVE_DRAG_BLOCKER_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'textarea',
  'select',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="menuitem"]',
  '[data-radix-collection-item]',
  '[data-workspace-board-preserve-open]'
].join(',')

export function isSidebarPointerDragBlocked(target: EventTarget | null, row: HTMLElement): boolean {
  if (!(target instanceof Node)) {
    return false
  }
  // Portaled hover content still bubbles through React; selecting its text must not start a row drag.
  if (!row.contains(target)) {
    return true
  }
  if (!(target instanceof Element)) {
    return false
  }
  const blocker = target.closest(INTERACTIVE_DRAG_BLOCKER_SELECTOR)
  return blocker !== null && row.contains(blocker) && blocker !== row
}

export function setSidebarPointerDragDocumentStyles(enabled: boolean): void {
  // Keep the normal pointer cursor; the preview and insertion line already communicate dragging.
  document.body.style.userSelect = enabled ? 'none' : ''
  document.documentElement.toggleAttribute(POINTER_DRAGGING_ATTR, enabled)
}

export function cloneSidebarDragSource(
  source: HTMLElement,
  additionalAttributes: readonly string[] = []
): HTMLElement {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cloneNode preserves the source HTMLElement's type.
  const clone = source.cloneNode(true) as HTMLElement
  const attributes = ['id', 'aria-describedby', 'data-worktree-drag-id', ...additionalAttributes]
  const selector = attributes.map((attribute) => `[${attribute}]`).join(',')
  for (const element of [clone, ...clone.querySelectorAll(selector)]) {
    for (const attribute of attributes) {
      element.removeAttribute(attribute)
    }
  }
  return clone
}

/** What the drag measured when it lifted the row, kept so nothing has to measure it again. */
export type SidebarDragPreview = {
  readonly preview: HTMLElement
  /** Where the pointer holds the row. */
  readonly offsetX: number
  readonly offsetY: number
  /** The row's own place and size when it was lifted. */
  readonly left: number
  readonly width: number
  readonly height: number
  readonly scale: number
  /** The list's box, from the drag's latest own reading. */
  listRect?: DOMRect
}

export function keepListRect(lifted: SidebarDragPreview | undefined, listRect: DOMRect): void {
  if (lifted) {
    lifted.listRect = listRect
  }
}

const SIDEBAR_DRAG_PREVIEW_SCALE = 1.015
// Keep the destination title visible while the pointer rests inside it.
const NESTING_GRAB = { offsetX: -16, offsetY: -16 }

export function sidebarDragPreviewGrab(
  drag: Pick<SidebarDragPreview, 'preview' | 'offsetX' | 'offsetY'>
): { readonly offsetX: number; readonly offsetY: number } {
  return drag.preview.hasAttribute('data-worktree-sidebar-nesting') ? NESTING_GRAB : drag
}

export function updateSidebarDragPreviewPosition(args: {
  preview: HTMLElement
  pointerX: number
  pointerY: number
  offsetX: number
  offsetY: number
}): void {
  const grab = sidebarDragPreviewGrab(args)
  const x = args.pointerX - grab.offsetX
  const y = args.pointerY - grab.offsetY
  args.preview.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${SIDEBAR_DRAG_PREVIEW_SCALE})`
}

export function createSidebarDragPreview(args: {
  sourceRow: HTMLElement
  /** The part of the row to show, when the row is wider than what it draws. */
  card?: HTMLElement | null
  pointerX: number
  pointerY: number
  draggedCount: number
}): SidebarDragPreview {
  const source = args.card ?? args.sourceRow
  const row = args.sourceRow.getBoundingClientRect()
  const rect = source.getBoundingClientRect()
  const preview = document.createElement('div')
  const clone = cloneSidebarDragSource(source)
  clone.dataset.sidebarDragCopy = ''
  // Kept within the row, not the card: it can be grabbed beside its card.
  const offsetX = Math.min(Math.max(args.pointerX, row.left), row.right) - rect.left
  const offsetY = Math.min(Math.max(args.pointerY, row.top), row.bottom) - rect.top

  preview.setAttribute(POINTER_DRAG_PREVIEW_ATTR, 'true')
  preview.setAttribute('aria-hidden', 'true')
  preview.appendChild(clone)

  if (args.draggedCount > 1) {
    const badge = document.createElement('span')
    badge.setAttribute(POINTER_DRAG_COUNT_ATTR, 'true')
    badge.textContent = String(args.draggedCount)
    preview.appendChild(badge)
  }

  preview.style.position = 'fixed'
  preview.style.left = '0'
  preview.style.top = '0'
  preview.style.width = `${rect.width}px`
  preview.style.height = `${rect.height}px`
  preview.style.pointerEvents = 'none'
  preview.style.transformOrigin = 'top left'
  updateSidebarDragPreviewPosition({
    preview,
    pointerX: args.pointerX,
    pointerY: args.pointerY,
    offsetX,
    offsetY
  })
  document.body.appendChild(preview)
  return {
    preview,
    offsetX,
    offsetY,
    left: rect.left,
    width: rect.width,
    height: rect.height,
    scale: SIDEBAR_DRAG_PREVIEW_SCALE
  }
}
