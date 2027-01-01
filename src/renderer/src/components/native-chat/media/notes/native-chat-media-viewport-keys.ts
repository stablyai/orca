import { IMAGE_VIEWER_ZOOM_STEP } from '@/lib/editor/view-state/image-viewer-zoom'
import type {
  PanZoomCursor,
  PanZoomViewport
} from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keybindingMatchesInput } from '#shared/keybindings/matching-input'
import type { NativeChatNoteMark } from './native-chat-media-notes'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'

export const MEDIA_VIEWER_CURSOR_CLASS: Record<PanZoomCursor, string> = {
  'zoom-in': 'cursor-zoom-in',
  'zoom-out': 'cursor-zoom-out',
  grab: 'cursor-grab',
  grabbing: 'cursor-grabbing'
}

export type NativeChatMediaViewerStep = {
  previous: (() => void) | null
  next: (() => void) | null
  index: number
  count: number
  blockedReason: string | null
}

/** Builds gallery step actions; stepping waits while notes are in progress so none are dropped. */
export function buildNativeChatMediaViewerStep({
  position,
  onPrevious,
  onNext,
  canStep,
  blockedReason
}: {
  position?: { index: number; count: number }
  onPrevious?: (() => void) | null
  onNext?: (() => void) | null
  canStep: boolean
  blockedReason: string
}): NativeChatMediaViewerStep | null {
  if (!position || position.count <= 1 || (onPrevious === undefined && onNext === undefined)) {
    return null
  }
  return {
    previous: canStep ? (onPrevious ?? null) : null,
    next: canStep ? (onNext ?? null) : null,
    ...position,
    blockedReason: canStep ? null : blockedReason
  }
}

const PAN_STEP_PX = 60
/** Shift+arrow pans this many ordinary steps at once. */
const LARGE_PAN_STEPS = 5
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
}

/** Keys on the focused media viewport: arrows pan a zoomed image, + − 0 zoom and fit, and Enter pins
 *  the middle of what is in view while annotating. True when the key was used. */
export function handleNativeChatMediaViewportKey(
  event: React.KeyboardEvent<HTMLDivElement>,
  {
    panZoom,
    annotating,
    onPlace
  }: {
    panZoom: Pick<PanZoomViewport, 'zoomBy' | 'fit' | 'isFitted' | 'canZoomIn' | 'canZoomOut'>
    annotating: boolean
    onPlace: (mark: NativeChatNoteMark) => void
  }
): boolean {
  // A number passes on what it doesn't use itself: its arrows move it, Enter opens it.
  const onNumber =
    event.target instanceof HTMLElement && event.target.dataset.nativeChatNote !== undefined
  if (
    (event.target !== event.currentTarget && !onNumber) ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey
  ) {
    return false
  }
  const arrow = ARROWS[event.key]
  if (arrow && !panZoom.isFitted) {
    const step = event.shiftKey ? PAN_STEP_PX * LARGE_PAN_STEPS : PAN_STEP_PX
    // The viewport's own wheel handling pans and keeps the image in bounds.
    event.currentTarget.dispatchEvent(
      new WheelEvent('wheel', {
        deltaX: arrow[0] * step,
        deltaY: arrow[1] * step,
        cancelable: true
      })
    )
    return true
  }
  if ((event.key === '+' || event.key === '=') && panZoom.canZoomIn) {
    panZoom.zoomBy(IMAGE_VIEWER_ZOOM_STEP)
    return true
  }
  if (event.key === '-' && panZoom.canZoomOut) {
    panZoom.zoomBy(1 / IMAGE_VIEWER_ZOOM_STEP)
    return true
  }
  if (event.key === '0') {
    panZoom.fit()
    return true
  }
  if (event.key === 'Enter' && annotating && !onNumber) {
    onPlace({ kind: 'pin', ...nativeChatVisibleMediaCenter(event.currentTarget) })
    return true
  }
  return false
}

/** Whether Escape would finish now: nothing below closes first. */
export function nativeChatEscapeFinishes(
  { status, pending, editing, locked }: NativeChatNotesEditor,
  listOpen: boolean
): boolean {
  const asking = status?.kind === 'error' && status.asking
  // While notes are being added, Escape waits.
  return !asking && !pending && !editing && !listOpen && !locked
}

/** Dialog-level Escape unwind: Discard's question → open note (its words are kept) →
 *  notes list → annotate mode → close viewer. */
export function handleNativeChatMediaEscape(
  event: KeyboardEvent,
  {
    editor,
    annotating,
    hideList,
    focusMedia,
    finishAnnotating,
    close
  }: {
    editor: Pick<
      NativeChatNotesEditor,
      'status' | 'setStatus' | 'pending' | 'editing' | 'keepDraft'
    >
    annotating: boolean
    /** Null while the notes list isn't open. */
    hideList: (() => void) | null
    focusMedia: () => void
    finishAnnotating: () => void
    close: () => void
  }
): void {
  event.preventDefault()
  // Holding Escape to dismiss a note or the list must not also close the viewer.
  if (event.repeat) {
    return
  }
  if (editor.status?.kind === 'error' && editor.status.asking) {
    editor.setStatus({ ...editor.status, asking: false })
  } else if (editor.pending || editor.editing) {
    editor.keepDraft()
    focusMedia()
  } else if (hideList) {
    hideList()
  } else if (annotating) {
    finishAnnotating()
  } else {
    close()
  }
}

/** Blocks a browser history step aimed outside the viewer while focus is inside it: Chromium's
 *  document-wide undo stack can otherwise undo typing in the blurred chat composer behind the
 *  viewer (for example after the note field's own undo history runs out). Returns true when blocked. */
export function guardNativeChatMediaHistoryBeforeInput(
  event: Pick<InputEvent, 'inputType' | 'target' | 'preventDefault' | 'stopPropagation'>,
  dialog: HTMLElement | null
): boolean {
  if (
    !dialog ||
    (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') ||
    !(document.activeElement instanceof Node) ||
    !dialog.contains(document.activeElement)
  ) {
    return false
  }
  // Edits inside the viewer (the note field's own text undo/redo) keep working.
  if (event.target instanceof Node && dialog.contains(event.target)) {
    return false
  }
  event.preventDefault()
  event.stopPropagation()
  return true
}

/** Dialog-level shortcuts: undo/redo, C to annotate, ←/→ to step, Shift+C to hide/show notes. */
export function handleNativeChatMediaDialogKey(
  event: React.KeyboardEvent<HTMLDivElement>,
  {
    editor,
    annotating,
    canAnnotate,
    step,
    startAnnotating,
    finishAnnotating,
    togglePanel,
    togglePlay = null
  }: {
    editor: Pick<NativeChatNotesEditor, 'undo' | 'redo'>
    annotating: boolean
    canAnnotate: boolean
    step: { previous: (() => void) | null; next: (() => void) | null } | null
    startAnnotating: () => void
    finishAnnotating: () => void
    togglePanel: () => void
    /** A video's Play/Pause, for Space; null for an image. */
    togglePlay?: (() => void) | null
  }
): void {
  // A control inside already acted on this key (the playback bar's Space): acting again would undo it.
  if (event.defaultPrevented) {
    return
  }
  // Typing keeps its own keys, the note field's native undo and redo of its words included.
  const typing =
    event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement
  if (typing) {
    return
  }
  // Shared matcher: exact modifiers, CapsLock-safe letters, and non-Latin Ctrl chords by physical key.
  const platform = getShortcutPlatform()
  const matches = (binding: string): boolean => keybindingMatchesInput(binding, event, platform)
  // Undo and redo belong to the annotation editor: Chromium keeps one undo stack for the whole
  // document, so a chord left to the browser can undo typing in the blurred chat composer behind
  // the viewer. Ctrl+Y is redo on Windows and Linux, as in Orca's other editors.
  const redo = matches('Mod+Shift+Z') || (platform !== 'darwin' && matches('Ctrl+Y'))
  if (matches('Mod+Z') || redo) {
    if (redo) {
      editor.redo()
    } else {
      editor.undo()
    }
    event.preventDefault()
    event.stopPropagation()
    return
  }
  // Space plays or pauses, except on a button, where it presses that button instead.
  if (
    event.key === ' ' &&
    togglePlay &&
    !(event.target instanceof HTMLButtonElement) &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey
  ) {
    event.preventDefault()
    togglePlay()
    return
  }
  if (matches('C') && canAnnotate) {
    event.preventDefault()
    if (annotating) {
      finishAnnotating()
    } else {
      startAnnotating()
    }
    return
  }
  if (step && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    const go = event.key === 'ArrowLeft' ? step.previous : step.next
    if (go && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault()
      go()
    }
    return
  }
  if (matches('Shift+C') && annotating) {
    event.preventDefault()
    togglePanel()
  }
}

/** The middle of the viewport in media coordinates (0–1), clamped to the media. */
function nativeChatVisibleMediaCenter(viewport: HTMLElement): { x: number; y: number } {
  const layer = viewport.querySelector('[data-native-chat-note-layer]')?.getBoundingClientRect()
  const view = viewport.getBoundingClientRect()
  if (!layer || layer.width === 0 || layer.height === 0) {
    return { x: 0.5, y: 0.5 }
  }
  const clamp = (value: number): number => Math.min(1, Math.max(0, value))
  return {
    x: clamp((view.left + view.width / 2 - layer.left) / layer.width),
    y: clamp((view.top + view.height / 2 - layer.top) / layer.height)
  }
}

/** Focuses the viewport on the next frame, unless focus moved meanwhile: a key pressed right after C
 *  (Enter opening a note) already put it where the user is typing. */
export function focusNativeChatMediaViewportSoon(viewport: HTMLElement | null): void {
  const from = document.activeElement
  requestAnimationFrame(() => {
    if (document.activeElement === from) {
      viewport?.focus({ preventScroll: true })
    }
  })
}

/** The viewport with zooming turned off (Fit still works): a video is annotated whole, since its
 *  frame is captured as shown. */
export function nativeChatFitOnlyPanZoom(panZoom: PanZoomViewport): PanZoomViewport {
  return {
    ...panZoom,
    // A click on the picture places a mark, or does nothing while a frame is captured; it never
    // zooms. Fitted and contained, there is nothing to drag to.
    canvasHandlers: {},
    cursor: null,
    zoomBy: () => {},
    showActualSize: () => {},
    canZoomIn: false,
    canZoomOut: false
  }
}
