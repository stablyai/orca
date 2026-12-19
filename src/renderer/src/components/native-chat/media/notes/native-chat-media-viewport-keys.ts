import { IMAGE_VIEWER_ZOOM_STEP } from '@/components/editor/viewer-viewport/image-viewer-zoom'
import type {
  PanZoomCursor,
  PanZoomViewport
} from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { keybindingMatchesInput } from '../../../../../../shared/keybindings/matching-input'
import type { NativeChatNoteMark } from './native-chat-media-notes'
import type { NativeChatNotesEditor } from './use-native-chat-notes-editor'
import type { ViewerActions } from './native-chat-media-viewer-props'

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
  help?: string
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
  position?: { index: number; count: number; help?: string }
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
  // Keys on a mark (move it) or inside the panel are theirs.
  if (event.target !== event.currentTarget || event.altKey || event.metaKey || event.ctrlKey) {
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
  if (event.key === 'Enter' && annotating) {
    onPlace({ kind: 'pin', ...nativeChatVisibleMediaCenter(event.currentTarget) })
    return true
  }
  return false
}

/** Dialog-level Escape unwind: confirm prompt → open note editor → annotate mode → close viewer. */
export function handleNativeChatMediaEscape(
  event: KeyboardEvent,
  {
    editor,
    annotating,
    showPanel,
    focusMedia,
    finishAnnotating,
    close
  }: {
    editor: Pick<
      NativeChatNotesEditor,
      'confirm' | 'setConfirm' | 'pending' | 'editing' | 'hasUnadded' | 'closeEditor'
    >
    annotating: boolean
    showPanel: () => void
    focusMedia: () => void
    finishAnnotating: () => void
    close: () => void
  }
): void {
  event.preventDefault()
  if (editor.confirm) {
    editor.setConfirm(null)
  } else if (editor.pending || editor.editing) {
    if (editor.hasUnadded) {
      showPanel()
      editor.setConfirm({ reason: 'cancel' })
    } else {
      editor.closeEditor()
      focusMedia()
    }
  } else if (annotating) {
    finishAnnotating()
  } else {
    close()
  }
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
  const typing =
    event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement
  // A control inside already acted on this key (the playback bar's Space): acting again would undo it.
  if (typing || event.defaultPrevented) {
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
  // Shared matcher: exact modifiers, CapsLock-safe letters, and non-Latin Ctrl chords by physical key.
  const platform = getShortcutPlatform()
  const matches = (binding: string): boolean => keybindingMatchesInput(binding, event, platform)
  if (matches('Mod+Z') || matches('Mod+Shift+Z')) {
    const applied = event.shiftKey ? editor.redo() : editor.undo()
    // Chromium can otherwise undo typing in a blurred note when history can't move.
    if (applied || annotating) {
      event.preventDefault()
    }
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

/** The viewer dialog's focus, close, Escape and shortcut actions for its current state. */
export function nativeChatMediaViewerActions({
  editor,
  annotating,
  canAnnotate,
  step,
  focusMedia,
  showPanel,
  close,
  startAnnotating,
  finishAnnotating,
  togglePanel,
  togglePlay
}: Omit<Parameters<typeof handleNativeChatMediaDialogKey>[1], 'editor'> & {
  editor: NativeChatNotesEditor
  focusMedia: () => void
  showPanel: () => void
  close: ViewerActions['close']
}): ViewerActions {
  return {
    focusMedia,
    close,
    onEscapeKeyDown: (event) =>
      handleNativeChatMediaEscape(event, {
        editor,
        annotating,
        showPanel,
        focusMedia,
        finishAnnotating,
        close: () => void close()
      }),
    onKeyDown: (event) =>
      handleNativeChatMediaDialogKey(event, {
        editor,
        annotating,
        canAnnotate,
        step,
        startAnnotating,
        finishAnnotating,
        togglePanel,
        togglePlay
      })
  }
}
