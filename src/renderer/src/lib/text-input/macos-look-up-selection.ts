import { isMac } from '@/app-shell/chrome/app-window-chrome'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { normalizeLookUpSelectionText } from '../../../../shared/text/look-up-selection-label'

export const canUseMacLookUp = isMac && !isPairedWebClientWindow()

const ANCHOR_CLEANUP_DELAY_MS = 250

let activeAnchorCleanup: (() => void) | null = null

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve())
  })
}

function hasLiveDomSelection(): boolean {
  const selection = window.getSelection()
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim().length > 0)
}

function clampCoordinate(value: number, max: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  return Math.round(Math.max(0, Math.min(value, Math.max(0, max))))
}

function saveSelectionRanges(selection: Selection | null): Range[] {
  if (!selection) {
    return []
  }
  const ranges: Range[] = []
  for (let i = 0; i < selection.rangeCount; i += 1) {
    ranges.push(selection.getRangeAt(i).cloneRange())
  }
  return ranges
}

function restoreSelectionRanges(selection: Selection | null, ranges: Range[]): void {
  if (!selection) {
    return
  }
  selection.removeAllRanges()
  for (const range of ranges) {
    if (document.contains(range.startContainer) && document.contains(range.endContainer)) {
      selection.addRange(range)
    }
  }
}

/**
 * Opens macOS's native Look Up popover for selected text.
 * Uses the live DOM selection when present so AppKit anchors directly over the selected word;
 * falls back to an invisible positioned text anchor for canvas/WebGL terminals or shadow DOM.
 */
export async function lookUpSelectionText(
  text: string,
  point?: { x: number; y: number },
  options?: { preferSyntheticAnchor?: boolean }
): Promise<boolean> {
  if (!canUseMacLookUp) {
    return false
  }
  const normalized = normalizeLookUpSelectionText(text)
  if (!normalized) {
    return false
  }

  activeAnchorCleanup?.()
  activeAnchorCleanup = null

  // Wait one frame so a closing context menu does not interfere with selection or popover placement.
  await nextAnimationFrame()

  if (!options?.preferSyntheticAnchor && hasLiveDomSelection()) {
    return window.api.ui.showDefinitionForSelection()
  }

  const selection = window.getSelection()
  const savedRanges = saveSelectionRanges(selection)
  const anchor = document.createElement('span')
  anchor.setAttribute('aria-hidden', 'true')
  anchor.textContent = normalized
  const x = clampCoordinate(point?.x ?? window.innerWidth / 2, window.innerWidth - 1)
  const y = clampCoordinate(point?.y ?? window.innerHeight / 2, window.innerHeight - 1)
  anchor.style.cssText = [
    'position:fixed',
    `left:${x}px`,
    `top:${y}px`,
    'color:transparent',
    'background:transparent',
    'pointer-events:none',
    'user-select:text',
    '-webkit-user-select:text',
    'white-space:pre',
    'font-size:13px',
    'line-height:1',
    'margin:0',
    'padding:0',
    'border:0'
  ].join(';')
  document.body.appendChild(anchor)

  let cleaned = false
  let cleanupTimer: number | null = null
  const cleanup = (): void => {
    if (cleaned) {
      return
    }
    cleaned = true
    if (cleanupTimer !== null) {
      window.clearTimeout(cleanupTimer)
      cleanupTimer = null
    }
    if (activeAnchorCleanup === cleanup) {
      activeAnchorCleanup = null
    }
    if (selection?.anchorNode && anchor.contains(selection.anchorNode)) {
      restoreSelectionRanges(selection, savedRanges)
    }
    anchor.remove()
  }
  activeAnchorCleanup = cleanup

  try {
    if (!selection) {
      cleanup()
      return false
    }
    const range = document.createRange()
    range.selectNodeContents(anchor)
    selection.removeAllRanges()
    selection.addRange(range)
    anchor.getBoundingClientRect()
    // Commit one paint frame so Chromium syncs selection bounds to RenderWidgetHostViewMac.
    await nextAnimationFrame()
    if (cleaned) {
      return false
    }
    const shown = await window.api.ui.showDefinitionForSelection()
    cleanupTimer = window.setTimeout(cleanup, ANCHOR_CLEANUP_DELAY_MS)
    return shown
  } catch {
    cleanup()
    return false
  }
}
