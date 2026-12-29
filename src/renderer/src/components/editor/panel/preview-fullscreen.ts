import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { FileContent } from '../loading/editor-panel-content-types'
import type { ActivePluginCustomEditor } from '@/store/plugins/file-editors/plugin-custom-editors'

type FullscreenListener = () => void

let activeFullscreenSurfaceId: string | null = null
const listeners = new Set<FullscreenListener>()

function syncDocumentFullscreenAttribute(): void {
  if (typeof document === 'undefined') {
    return
  }
  if (activeFullscreenSurfaceId !== null) {
    document.documentElement.setAttribute('data-preview-fullscreen-active', '')
  } else {
    document.documentElement.removeAttribute('data-preview-fullscreen-active')
  }
}

function notifyListeners(): void {
  syncDocumentFullscreenAttribute()
  for (const listener of listeners) {
    listener()
  }
}

export function subscribePreviewFullscreen(listener: FullscreenListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getPreviewFullscreenSurfaceId(): string | null {
  return activeFullscreenSurfaceId
}

export function enterPreviewFullscreen(surfaceId: string): void {
  if (activeFullscreenSurfaceId === surfaceId) {
    return
  }
  activeFullscreenSurfaceId = surfaceId
  notifyListeners()
}

export function exitPreviewFullscreen(surfaceId?: string): void {
  if (activeFullscreenSurfaceId === null) {
    return
  }
  if (surfaceId !== undefined && activeFullscreenSurfaceId !== surfaceId) {
    return
  }
  activeFullscreenSurfaceId = null
  notifyListeners()
}

export function togglePreviewFullscreen(surfaceId: string): void {
  if (activeFullscreenSurfaceId === surfaceId) {
    exitPreviewFullscreen(surfaceId)
  } else {
    enterPreviewFullscreen(surfaceId)
  }
}

export function __resetPreviewFullscreenForTests(): void {
  activeFullscreenSurfaceId = null
  syncDocumentFullscreenAttribute()
  listeners.clear()
}

export type EditorPreviewFullscreenParams = {
  activeFile: Pick<OpenFile, 'mode'>
  fileContent: Pick<FileContent, 'isBinary' | 'isImage' | 'mediaUrl' | 'csvPreview'> | undefined
  isMarkdown: boolean
  isMermaid: boolean
  isSvg: boolean
  isCsv: boolean
  isNotebook: boolean
  activeCustomEditor: ActivePluginCustomEditor | null
}

/** True for Markdown and other document/media preview surfaces hosted in EditorPanel. */
export function canToggleEditorPreviewFullscreen({
  activeFile,
  fileContent,
  isMarkdown,
  isMermaid,
  isSvg,
  isCsv,
  isNotebook,
  activeCustomEditor
}: EditorPreviewFullscreenParams): boolean {
  if (activeFile.mode === 'markdown-preview') {
    return true
  }
  if (isMarkdown || isMermaid || isSvg || isCsv || isNotebook) {
    return true
  }
  if (activeCustomEditor !== null) {
    return true
  }
  if (fileContent?.csvPreview !== undefined) {
    return true
  }
  return Boolean(fileContent?.isBinary && (fileContent.isImage || fileContent.mediaUrl))
}

// Match only floating interactive overlays; permanent landmarks like the left worktree sidebar carry role="listbox".
const BLOCKING_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[data-browser-find-bar]',
  '[data-slot="select-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="hover-card-content"]'
].join(',')

export function hasOpenBlockingOverlay(
  root: ParentNode | null = typeof document !== 'undefined' ? document : null
): boolean {
  if (!root) {
    return false
  }
  const candidates = root.querySelectorAll<HTMLElement>(BLOCKING_OVERLAY_SELECTOR)
  for (const element of candidates) {
    if (element.hidden || element.closest('[hidden], [inert]')) {
      continue
    }
    return true
  }
  return false
}

export type EscapeKeyLike = Pick<
  KeyboardEvent,
  | 'key'
  | 'defaultPrevented'
  | 'isComposing'
  | 'keyCode'
  | 'metaKey'
  | 'ctrlKey'
  | 'altKey'
  | 'shiftKey'
>

/** Only plain Escape with no modal, popover, menu, or inner widget consuming it exits fullscreen. */
export function shouldExitPreviewFullscreenOnEscape(
  event: EscapeKeyLike,
  options: { activeModal: string; hasBlockingOverlay: boolean }
): boolean {
  if (event.key !== 'Escape') {
    return false
  }
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
    return false
  }
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
    return false
  }
  if (options.activeModal !== 'none' || options.hasBlockingOverlay) {
    return false
  }
  return true
}

/** True when a page-scoped guest Escape should exit preview fullscreen rather than yield to an inner overlay/tool. */
export function shouldExitPreviewFullscreenOnGuestEscape(options: {
  activeModal: string
  hasBlockingOverlay: boolean
  hasActiveInnerMode: boolean
}): boolean {
  if (options.hasActiveInnerMode) {
    return false
  }
  if (options.activeModal !== 'none' || options.hasBlockingOverlay) {
    return false
  }
  return true
}

export type PreviewScrollElement = Pick<
  Element,
  | 'clientHeight'
  | 'scrollHeight'
  | 'scrollTop'
  | 'isConnected'
  | 'addEventListener'
  | 'removeEventListener'
> & {
  closest: (selector: string) => unknown
}

export type PreviewScrollRoot = {
  querySelectorAll: (selector: string) => Iterable<PreviewScrollElement>
}

export type PreviewScrollSnapshot = {
  element: PreviewScrollElement
  scrollTop: number
  previousMaxScroll: number
}

// Search document viewports in priority order so an earlier-in-DOM overflowing TOC never steals the scroll target.
const PRIMARY_SCROLL_CONTAINER_SELECTORS = [
  '.markdown-preview',
  '.rich-markdown-editor-shell .scrollbar-editor',
  '.mermaid-viewer'
] as const

const EXCLUDED_SCROLL_CONTAINER_ANCESTOR = '.markdown-toc-panel'

export function selectExitScrollSnapshot(
  freshSnapshot: PreviewScrollSnapshot | null,
  retainedEntrySnapshot: PreviewScrollSnapshot | null
): PreviewScrollSnapshot | null {
  return freshSnapshot ?? retainedEntrySnapshot
}

export function computeProportionalScrollTop({
  scrollTop,
  previousMaxScroll,
  nextMaxScroll,
  bottomTolerancePx = 4
}: {
  scrollTop: number
  previousMaxScroll: number
  nextMaxScroll: number
  bottomTolerancePx?: number
}): number {
  if (nextMaxScroll <= 0 || previousMaxScroll <= 0 || scrollTop <= 0) {
    return 0
  }
  // Keep bottom-pinned readers at the exact bottom after reflow widens or narrows wrapped lines.
  if (previousMaxScroll - scrollTop <= bottomTolerancePx) {
    return nextMaxScroll
  }
  const ratio = Math.min(1, Math.max(0, scrollTop / previousMaxScroll))
  return Math.round(ratio * nextMaxScroll)
}

function isScrollablePreviewViewport(element: PreviewScrollElement): boolean {
  return (
    element.clientHeight > 0 &&
    element.scrollHeight > element.clientHeight + 1 &&
    !element.closest(EXCLUDED_SCROLL_CONTAINER_ANCESTOR)
  )
}

export function findPrimaryPreviewScrollContainer(
  root: PreviewScrollRoot | null
): PreviewScrollElement | null {
  if (!root) {
    return null
  }
  for (const selector of PRIMARY_SCROLL_CONTAINER_SELECTORS) {
    for (const el of root.querySelectorAll(selector)) {
      if (isScrollablePreviewViewport(el)) {
        return el
      }
    }
  }
  for (const el of root.querySelectorAll('.scrollbar-editor')) {
    if (isScrollablePreviewViewport(el)) {
      return el
    }
  }
  if (
    typeof document === 'undefined' ||
    typeof Node === 'undefined' ||
    typeof NodeFilter === 'undefined' ||
    !(root instanceof Node)
  ) {
    return null
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  let current = walker.nextNode()
  while (current) {
    if (current instanceof HTMLElement && isScrollablePreviewViewport(current)) {
      const overflowY = getComputedStyle(current).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') {
        return current
      }
    }
    current = walker.nextNode()
  }
  return null
}

export function capturePreviewScrollSnapshot(
  root: PreviewScrollRoot | null
): PreviewScrollSnapshot | null {
  const element = findPrimaryPreviewScrollContainer(root)
  if (!element) {
    return null
  }
  const previousMaxScroll = Math.max(0, element.scrollHeight - element.clientHeight)
  return {
    element,
    scrollTop: element.scrollTop,
    previousMaxScroll
  }
}

export function restorePreviewScrollSnapshot(snapshot: PreviewScrollSnapshot): void {
  const { element, scrollTop, previousMaxScroll } = snapshot
  if (!element.isConnected) {
    return
  }
  const nextMaxScroll = Math.max(0, element.scrollHeight - element.clientHeight)
  element.scrollTop = computeProportionalScrollTop({
    scrollTop,
    previousMaxScroll,
    nextMaxScroll
  })
}
