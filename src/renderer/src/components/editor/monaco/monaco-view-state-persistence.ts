import { matchesPendingEditorFocusRequest } from '../commands/pending-editor-focus-request'
import { useAppStore } from '@/store/index'
import type { MutableRefObject, RefObject } from 'react'
import type { editor } from 'monaco-editor'
import {
  editorSelectionCache,
  editorViewStateCache,
  markdownModePositionCache,
  scrollTopCache,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'

const pendingMarkdownHandoff = new WeakSet<editor.IStandaloneCodeEditor>()

type MonacoViewStateTrackingParams = {
  editorInstance: editor.IStandaloneCodeEditor
  fileIdRef: MutableRefObject<string>
  viewStateKey: string
  scrollThrottleTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>
  setEditorCursorLine: (fileId: string, line: number) => void
}

function editorViewStateKey(
  editorInstance: editor.IStandaloneCodeEditor,
  viewStateKey: string
): string | null {
  const model = editorInstance.getModel()
  return model ? JSON.stringify([viewStateKey, model.uri.toString()]) : null
}

export function installMonacoViewStateTracking(params: MonacoViewStateTrackingParams): {
  cursorPositionSub: { dispose: () => void }
  scrollStateSub: { dispose: () => void }
} {
  const { editorInstance, fileIdRef, viewStateKey, scrollThrottleTimerRef, setEditorCursorLine } =
    params

  const pos = editorInstance.getPosition()
  if (pos) {
    setEditorCursorLine(fileIdRef.current, pos.lineNumber)
  }
  const cursorPositionSub = editorInstance.onDidChangeCursorPosition((e) => {
    setEditorCursorLine(fileIdRef.current, e.position.lineNumber)
  })

  // Why: only the resting scroll position matters, so trailing-throttle writes (~150ms) instead of writing every 60fps frame.
  const scrollStateSub = editorInstance.onDidScrollChange((e) => {
    if (scrollThrottleTimerRef.current !== null) {
      clearTimeout(scrollThrottleTimerRef.current)
    }
    scrollThrottleTimerRef.current = setTimeout(() => {
      setWithLRU(scrollTopCache, viewStateKey, e.scrollTop)
      scrollThrottleTimerRef.current = null
    }, 150)
  })

  return { cursorPositionSub, scrollStateSub }
}

export function restoreMonacoViewState(
  editorInstance: editor.IStandaloneCodeEditor,
  viewStateKey: string,
  canFocus?: () => boolean
): void {
  const cacheKey = editorViewStateKey(editorInstance, viewStateKey)
  const savedViewState = cacheKey === null ? undefined : editorViewStateCache.get(cacheKey)
  const handoff = markdownModePositionCache.get(viewStateKey)
  if (handoff?.mode === 'rich' && editorInstance.getModel()?.getLanguageId() === 'markdown') {
    pendingMarkdownHandoff.add(editorInstance)
    requestAnimationFrame(() => {
      pendingMarkdownHandoff.delete(editorInstance)
      const model = editorInstance.getModel()
      if (!model || markdownModePositionCache.get(viewStateKey) !== handoff) {
        return
      }
      // Restore folds first, then let the passage from Rich override the saved viewport.
      if (savedViewState) {
        editorInstance.restoreViewState(savedViewState)
      }
      const maxLine = Math.max(1, model.getLineCount())
      const clampLine = (line: number): number => Math.min(Math.max(1, Math.round(line)), maxLine)
      const topLine = clampLine(handoff.topLine)
      const cursorLine = clampLine(handoff.cursorLine ?? handoff.topLine)
      editorInstance.setPosition({ lineNumber: cursorLine, column: 1 })
      if (typeof editorInstance.getTopForLineNumber === 'function') {
        editorInstance.setScrollTop(editorInstance.getTopForLineNumber(topLine))
      } else {
        editorInstance.revealLineNearTop(topLine)
      }
      setWithLRU(scrollTopCache, viewStateKey, editorInstance.getScrollTop())
      setWithLRU(markdownModePositionCache, viewStateKey, { mode: 'source', topLine, cursorLine })
      if (canFocus?.() !== false) {
        editorInstance.focus()
      }
    })
    return
  }
  const savedSelections = editorSelectionCache.get(viewStateKey)
  const savedScrollTop = scrollTopCache.get(viewStateKey)
  const applySaved = (): void => {
    if (savedViewState) {
      editorInstance.restoreViewState(savedViewState)
    } else {
      if (savedSelections) {
        editorInstance.setSelections(savedSelections)
      }
      if (savedScrollTop !== undefined) {
        editorInstance.setScrollTop(savedScrollTop)
      }
    }
  }
  if (savedViewState || savedScrollTop !== undefined || savedSelections) {
    // Why: @monaco-editor/react creates the editor while its container is display:none, so Monaco
    // still holds its 5px minimum size here; re-measure before restoring wrapped offsets.
    editorInstance.layout(undefined, true)
    // Apply saved state before focusing so immediate typing lands at the restored cursor without a scroll-0 flash.
    applySaved()
    if (canFocus?.() !== false) {
      editorInstance.focus()
    }
    const container =
      typeof editorInstance.getContainerDomNode === 'function'
        ? editorInstance.getContainerDomNode()
        : null
    let cancelled = false
    const inputEvents = ['keydown', 'pointerdown', 'wheel'] as const
    const cancel = (): void => {
      cancelled = true
      if (container) {
        for (const type of inputEvents) {
          container.removeEventListener(type, cancel, { capture: true })
        }
      }
    }
    if (container) {
      for (const type of inputEvents) {
        container.addEventListener(type, cancel, { capture: true, passive: true })
      }
    }
    const disposeSub =
      typeof editorInstance.onDidDispose === 'function' ? editorInstance.onDidDispose(cancel) : null
    requestAnimationFrame(() => {
      const stillActive = !cancelled
      cancel()
      disposeSub?.dispose()
      if (stillActive && editorInstance.getModel()) {
        applySaved()
      }
    })
  } else if (canFocus?.() !== false) {
    editorInstance.focus()
  }
}

// Accept the ref so effect cleanup can read the current instance without violating ref-in-cleanup lint.
export function snapshotMonacoViewState(
  editorRef: MutableRefObject<editor.IStandaloneCodeEditor | null>,
  viewStateKey: string,
  fileId: string,
  tabId?: string
): void {
  const ed = editorRef.current
  if (ed) {
    const owner = tabId ? { fileId, tabId } : fileId
    const cacheKey = editorViewStateKey(ed, viewStateKey)
    const viewState = ed.saveViewState()
    if (cacheKey !== null && viewState) {
      setWithLRU(editorViewStateCache, cacheKey, viewState, undefined, owner)
    }
    setWithLRU(scrollTopCache, viewStateKey, ed.getScrollTop(), undefined, owner)
    const selections = ed.getSelections()
    if (selections) {
      setWithLRU(editorSelectionCache, viewStateKey, selections, undefined, owner)
    }
    if (!pendingMarkdownHandoff.has(ed) && ed.getModel()?.getLanguageId() === 'markdown') {
      const visibleRanges = ed.getVisibleRanges?.() ?? []
      const topLine = visibleRanges[0]?.startLineNumber
      if (topLine !== undefined && topLine >= 1) {
        const pos = ed.getPosition()
        const cursorLine =
          pos &&
          visibleRanges.some(
            (range) =>
              pos.lineNumber >= range.startLineNumber && pos.lineNumber <= range.endLineNumber
          )
            ? pos.lineNumber
            : topLine
        setWithLRU(markdownModePositionCache, viewStateKey, { mode: 'source', topLine, cursorLine })
      }
    }
  }
}

/** Checks and retires any matching pending focus handoff, returning whether this mount may take focus. */
export function resolveMountedEditorAutoFocus(params: {
  fileId: string
  worktreeId: string | undefined
  viewStateId: string | undefined
  suppressedBySiblingReveal: boolean
  autoFocusOwnerRef: RefObject<boolean>
}): () => boolean {
  const state = useAppStore.getState()
  const focusRequest = state.pendingEditorFocusRequest
  const matchedRequest =
    focusRequest &&
    matchesPendingEditorFocusRequest(focusRequest, {
      fileId: params.fileId,
      worktreeId: params.worktreeId,
      viewStateId: params.viewStateId
    })
      ? focusRequest
      : null
  if (matchedRequest) {
    state.consumeEditorFocusRequest(matchedRequest.token)
  }
  return () => {
    if (params.suppressedBySiblingReveal || params.autoFocusOwnerRef.current === false) {
      return false
    }
    if (matchedRequest) {
      if (matchedRequest.expiresAt <= Date.now()) {
        return false
      }
      const active = typeof document !== 'undefined' ? document.activeElement : null
      return (
        active === null ||
        active === document.body ||
        active === matchedRequest.focusedAtOpen?.deref()
      )
    }
    return true
  }
}
