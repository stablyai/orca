import type { RefObject } from 'react'
import type { IDisposable, editor } from 'monaco-editor'
import { diffViewStateCache, setWithLRU } from '@/lib/editor/view-state/editor-view-state-cache'
import { resolveMountedEditorAutoFocus } from '../../monaco/monaco-view-state-persistence'
import { leaveLastUsedNoteBox, trackLastUsedNoteBox } from '../../../diff-comments/note-edit-focus'

const SETTLE_WINDOW_MS = 1000
// Files whose diff left while a note was being typed: the next one gives the focus to that note.
const diffsLeftInNoteBox = new Set<string>()

/**
 * Restores a cached diff view state next frame, then re-applies it if the mount layout shifts it away.
 * Why: retained models reach Monaco with a cached diff, so inline wrapped diffs mount with view zones
 * sized for a stale wrap width. Monaco shrinks them a task later and the hidden original editor's
 * scroll sync clamps the restored position away. The settle window starts at the first restore, so a
 * slow first frame can't use it up. Disposing ends only the settle window.
 */
export function restoreDiffViewStateWhileLayoutSettles(
  diffEditor: editor.IStandaloneDiffEditor,
  viewState: editor.IDiffEditorViewState,
  onInitialRestore?: () => void
): IDisposable {
  const originalEditor = diffEditor.getOriginalEditor()
  const modifiedEditor = diffEditor.getModifiedEditor()
  const savedScroll = viewState.modified?.viewState
  const subscriptions: IDisposable[] = []
  let settling = true
  let restored = false
  let restoring = false
  let checkPending = false
  let frame: number | null = null
  let settleTimer: ReturnType<typeof setTimeout> | undefined

  const restore = (): void => {
    const firstRestore = !restored
    if (diffEditor.getModel()) {
      restored = true
      restoring = true
      try {
        diffEditor.restoreViewState(viewState)
      } finally {
        restoring = false
      }
      if (firstRestore) {
        onInitialRestore?.()
      }
    }
  }
  const restoreAndStartSettling = (): void => {
    frame = null
    if (!settling) {
      return
    }
    restore()
    if (settling) {
      settleTimer = setTimeout(stopSettling, SETTLE_WINDOW_MS)
    }
  }
  // Same math as Monaco's restore: saved first visible position minus its offset, clamped to the scroll range.
  const hasDrifted = (): boolean => {
    if (!savedScroll) {
      return false
    }
    const { lineNumber, column } = savedScroll.firstPosition
    const target =
      modifiedEditor.getTopForPosition(lineNumber, column) - savedScroll.firstPositionDeltaTop
    const maxTop = modifiedEditor.getScrollHeight() - modifiedEditor.getLayoutInfo().height
    return Math.abs(modifiedEditor.getScrollTop() - Math.max(0, Math.min(target, maxTop))) >= 1
  }
  const stopSettling = (): void => {
    settling = false
    if (frame !== null) {
      cancelAnimationFrame(frame)
      frame = null
    }
    clearTimeout(settleTimer)
    for (const subscription of subscriptions.splice(0)) {
      subscription.dispose()
    }
  }
  // A microtask runs after Monaco re-anchors scroll at the end of its zone update, and before paint.
  const checkAfterHeightChange = (event: editor.IContentSizeChangedEvent): void => {
    if (!restored || !event.contentHeightChanged || checkPending) {
      return
    }
    checkPending = true
    queueMicrotask(() => {
      checkPending = false
      if (settling && diffEditor.getModel() && hasDrifted()) {
        restore()
      }
    })
  }

  // Apply the first cursor/selection/scroll restore synchronously before focus so immediate typing cannot cancel it.
  restore()
  frame = requestAnimationFrame(restoreAndStartSettling)
  diffEditor.onDidDispose(stopSettling)
  // Capture on the diff container so wheel, scrollbar, overview ruler, and either pane end the window.
  const container = diffEditor.getContainerDomNode()
  const inputEvents = ['pointerdown', 'wheel', 'keydown'] as const
  for (const type of inputEvents) {
    container.addEventListener(type, stopSettling, { capture: true, passive: true })
  }
  // Why: goToDiff can scroll without moving the cursor (e.g. single hunk), so end settling before it runs.
  const hasOwnGoToDiff = Object.hasOwn(diffEditor, 'goToDiff')
  const originalGoToDiff = typeof diffEditor.goToDiff === 'function' ? diffEditor.goToDiff : null
  if (originalGoToDiff) {
    diffEditor.goToDiff = (target) => {
      stopSettling()
      originalGoToDiff.call(diffEditor, target)
    }
  }
  subscriptions.push(
    originalEditor.onDidContentSizeChange(checkAfterHeightChange),
    modifiedEditor.onDidContentSizeChange(checkAfterHeightChange),
    // A model swap restores its own fresher state, and user input owns the position from then on.
    originalEditor.onDidChangeModel(stopSettling),
    modifiedEditor.onDidChangeModel(stopSettling),
    // Programmatic navigation (header next/previous change) happens outside the container.
    modifiedEditor.onDidChangeCursorPosition((event) => {
      if (!restoring && event.source === 'api') {
        stopSettling()
      }
    }),
    {
      dispose: () => {
        if (originalGoToDiff) {
          if (hasOwnGoToDiff) {
            diffEditor.goToDiff = originalGoToDiff
          } else {
            Reflect.deleteProperty(diffEditor, 'goToDiff')
          }
        }
        for (const type of inputEvents) {
          container.removeEventListener(type, stopSettling, { capture: true })
        }
      }
    }
  )

  return { dispose: stopSettling }
}

export function snapshotDiffViewState(
  diffEditor: editor.IStandaloneDiffEditor | null,
  modelKey: string,
  fileId: string | undefined,
  tabId: string | undefined
): void {
  if (diffEditor && leaveLastUsedNoteBox(diffEditor.getContainerDomNode())) {
    diffsLeftInNoteBox.add(fileId ?? modelKey)
  }
  const currentViewState = diffEditor?.saveViewState()
  if (currentViewState) {
    const owner = fileId && tabId ? { fileId, tabId } : undefined
    setWithLRU(diffViewStateCache, modelKey, currentViewState, undefined, owner)
  }
}

export function restoreAndFocusMountedDiffEditor(params: {
  diffEditor: editor.IStandaloneDiffEditor
  editable: boolean
  modelKey: string
  modelOwnerKey: string | undefined
  viewStateId: string | undefined
  worktreeId: string | undefined
  autoFocusOwnerRef: RefObject<boolean>
}): IDisposable | null {
  const {
    diffEditor,
    editable,
    modelKey,
    modelOwnerKey,
    viewStateId,
    worktreeId,
    autoFocusOwnerRef
  } = params
  const canFocus = resolveMountedEditorAutoFocus({
    fileId: modelOwnerKey ?? modelKey,
    worktreeId,
    viewStateId: viewStateId ?? modelKey,
    suppressedBySiblingReveal: false,
    autoFocusOwnerRef
  })
  const diffNode = diffEditor.getContainerDomNode()
  const fileKey = modelOwnerKey ?? modelKey
  const leftInNoteBox = diffsLeftInNoteBox.has(fileKey)
  trackLastUsedNoteBox(diffNode)
  // Kept until something in the diff is used: the box may stay out of view on this visit.
  diffNode.addEventListener('focusin', () => diffsLeftInNoteBox.delete(fileKey))
  const focusIfOwned = (): void => {
    if (!canFocus()) {
      return
    }
    ;(editable ? diffEditor.getModifiedEditor() : diffEditor).focus()
    if (leftInNoteBox) {
      diffsLeftInNoteBox.add(fileKey)
      // The box takes its caret back once it shows. An open dialog has kept the focus.
      const active = document.activeElement
      if (active instanceof HTMLElement && diffNode.contains(active)) {
        active.blur()
      }
    }
  }
  const savedViewState = diffViewStateCache.get(modelKey)
  if (!savedViewState) {
    focusIfOwned()
    return null
  }
  return restoreDiffViewStateWhileLayoutSettles(diffEditor, savedViewState, focusIfOwned)
}
