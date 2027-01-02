import { isNativeChatTextKey } from '@/lib/text-input/focus/native-chat-typing-redirect'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import {
  EDITOR_FOCUS_REQUEST_TTL_MS,
  type PendingEditorFocusRequest,
  type PendingEditorReveal
} from '../types/pending-editor-reveal'
import type { OpenFile } from '../types/open-file'
import type { AppState } from '../../../types'

export let nextEditorFocusRequestToken = 0

/** Asks an editor view to take the keyboard once it is on screen, unless the user types elsewhere by then. */
export function createEditorFocusRequest(
  view: Pick<PendingEditorFocusRequest, 'fileId' | 'worktreeId' | 'viewStateId'>
): PendingEditorFocusRequest {
  return {
    ...view,
    focusedAtOpen:
      typeof document === 'undefined' || !document.activeElement
        ? null
        : new WeakRef(document.activeElement),
    expiresAt: Date.now() + EDITOR_FOCUS_REQUEST_TTL_MS,
    token: ++nextEditorFocusRequestToken
  }
}

/** Terminals handle these keys on keydown, so no input event reports them. */
function isPlainEditingKey(event: KeyboardEvent): boolean {
  return (
    ['Backspace', 'Delete', 'Enter'].includes(event.key) &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.target instanceof HTMLElement &&
    takesTyping(event.target)
  )
}

/** Finds the field the user went on typing in while a slow server still has to draw the opened tab. */
export function watchTyping(onTyped: () => void): {
  field: () => HTMLElement | null
  stop: () => void
} {
  let typedIn: EventTarget | null = null
  const isMac = navigator.userAgent.includes('Mac')
  const note = (event: Event): void => {
    if (
      !(event instanceof KeyboardEvent) ||
      isNativeChatTextKey(event, isMac) ||
      isPlainEditingKey(event)
    ) {
      typedIn = event.target
      onTyped()
    }
  }
  // Terminals and Monaco may fire no input event; a paste or dictation presses no text key.
  const events = ['keydown', 'input', 'paste']
  const stop = (): void => {
    clearTimeout(limit)
    events.forEach((name) => document.removeEventListener(name, note, true))
  }
  // An open whose tab is never drawn may report no end.
  const limit = setTimeout(stop, EDITOR_FOCUS_REQUEST_TTL_MS)
  events.forEach((name) => document.addEventListener(name, note, true))
  return {
    field: () => {
      const active = document.activeElement
      return active === typedIn && active instanceof HTMLElement && takesTyping(active)
        ? active
        : null
    },
    stop
  }
}

const pendingEditorLineRevealFrameIds = new Set<number>()

export function cancelPendingEditorLineRevealFrames(): void {
  if (typeof cancelAnimationFrame === 'function') {
    for (const frameId of pendingEditorLineRevealFrameIds) {
      cancelAnimationFrame(frameId)
    }
  }
  pendingEditorLineRevealFrameIds.clear()
}

function trackEditorLineRevealFrameId(frameId: number): void {
  pendingEditorLineRevealFrameIds.add(frameId)
}

function requestTrackedEditorLineRevealFrame(callback: FrameRequestCallback): void {
  let completed = false
  let frameId: number | undefined
  frameId = requestAnimationFrame((timestamp) => {
    completed = true
    if (frameId !== undefined) {
      pendingEditorLineRevealFrameIds.delete(frameId)
    }
    callback(timestamp)
  })
  if (!completed) {
    trackEditorLineRevealFrameId(frameId)
  }
}

/** Publishes a jump two frames from now, in place of any earlier one. */
export function scheduleEditorReveal(get: () => AppState, publish: () => void): void {
  // Why: openFile may remount Monaco async; the reveal must land after remount or the old editor clears it.
  cancelPendingEditorLineRevealFrames()
  get().setPendingEditorReveal(null)
  requestTrackedEditorLineRevealFrame(() => requestTrackedEditorLineRevealFrame(publish))
}

export function scheduleEditorLineReveal(
  get: () => AppState,
  filePath: string,
  line: number,
  column?: number,
  fileId?: string,
  options?: Pick<PendingEditorReveal, 'viewStateId' | 'canApply' | 'onApplied'> & {
    beforePublish?: () => void
  }
): void {
  scheduleEditorReveal(get, () => {
    if (options?.canApply?.() === false) {
      return
    }
    const { beforePublish, ...revealOptions } = options ?? {}
    beforePublish?.()
    get().setPendingEditorReveal({
      filePath,
      fileId,
      line,
      column: column ?? 1,
      matchLength: 0,
      ...revealOptions
    })
  })
}

/** Asks an editor tab that is already in front to take the keyboard, now or once its content has loaded. */
export function createFrontEditorFocusRequest(
  openFiles: readonly Pick<OpenFile, 'id' | 'worktreeId'>[],
  worktreeId: string,
  tab: { id: string; entityId: string }
): PendingEditorFocusRequest {
  return {
    ...createEditorFocusRequest({
      fileId: tab.entityId,
      // A tab can show a file of another workspace.
      worktreeId: openFiles.find((file) => file.id === tab.entityId)?.worktreeId ?? worktreeId,
      viewStateId: tab.id
    }),
    focusedAtOpen: null
  }
}
