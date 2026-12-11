import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { areSameFilePaths } from './definition-candidate-ranking'
import { editorNavigationHistory, type EditorNavigationLocation } from './navigation-history'

export type HistoryEditorContext = {
  worktreeId: string
  filePath: string
  relativePath: string
  mode?: 'edit' | 'diff'
  diffSide?: 'original' | 'modified'
}

// Monaco CursorChangeReason.Explicit === 3 (mouse click, keyboard nav, etc.).
const CURSOR_REASON_EXPLICIT = 3
const IGNORED_CURSOR_SOURCES = new Set([
  'model',
  'modelChange',
  'recoverFromMarkers',
  'viewState',
  'type',
  'paste',
  'cut',
  'deleteLeft',
  'deleteRight',
  'undo',
  'redo'
])

let pendingRestoreTimer: number | null = null
let pendingRestoreScope: { worktreeId: string; filePath: string } | null = null

export function clearPendingNavigationRestore(): void {
  pendingRestoreScope = null
  if (pendingRestoreTimer !== null) {
    window.clearTimeout(pendingRestoreTimer)
    pendingRestoreTimer = null
  }
}

function beginCrossFileRestore(worktreeId: string, filePath: string): void {
  clearPendingNavigationRestore()
  pendingRestoreScope = { worktreeId, filePath }
  // Safety expiry in case the target editor was already mounted and no reveal callback fired.
  pendingRestoreTimer = window.setTimeout(() => {
    clearPendingNavigationRestore()
  }, 500)
}

function isPendingRestoreFor(worktreeId: string, filePath: string): boolean {
  return (
    pendingRestoreScope !== null &&
    pendingRestoreScope.worktreeId === worktreeId &&
    areSameFilePaths(pendingRestoreScope.filePath, filePath)
  )
}

function resolveRuntimeEnvironmentId(worktreeId: string): string | null {
  return runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), worktreeId) ?? null
}

function isProgrammaticJumpSource(source: string): boolean {
  return (
    source === 'quickOpen' ||
    source === 'code.jump' ||
    source === 'editor.action.gotoLine' ||
    source.startsWith('code.') ||
    source.includes('Definition')
  )
}

/** Records an explicit jump (e.g. Go to Definition / Peek navigation) from origin to destination. */
export function recordNavigationHistoryJump(
  origin: EditorNavigationLocation | null,
  destination: EditorNavigationLocation
): void {
  if (editorNavigationHistory.isRestoring()) {
    return
  }
  clearPendingNavigationRestore()
  if (origin) {
    editorNavigationHistory.record(origin)
  }
  editorNavigationHistory.record(destination, { forceNewEntry: true })
}

/** Subscribes to explicit cursor movements and Quick Open / Go-to-Line jumps to populate history. */
export function installEditorNavigationHistoryTracking(
  editorInstance: Monaco.editor.ICodeEditor,
  getContext: () => HistoryEditorContext | null
): () => void {
  let lastKnownPos = editorInstance.getPosition()

  const cursorSub = editorInstance.onDidChangeCursorPosition((event) => {
    const prevPos = lastKnownPos
    lastKnownPos = event.position

    if (editorNavigationHistory.isRestoring()) {
      return
    }
    const context = getContext()
    if (!context?.worktreeId || !context.filePath) {
      return
    }
    if (isPendingRestoreFor(context.worktreeId, context.filePath)) {
      if (event.source === 'mouse' || event.source === 'keyboard') {
        clearPendingNavigationRestore()
      } else {
        return
      }
    }
    if (event.source && IGNORED_CURSOR_SOURCES.has(event.source)) {
      return
    }

    const isJump = Boolean(event.source && isProgrammaticJumpSource(event.source))
    // Monaco `Cmd+Shift+O` (`code.jump`) and `Ctrl+G` emit `reason = 0 (NotSet)`; allow them explicitly.
    if (!isJump && event.reason !== CURSOR_REASON_EXPLICIT) {
      return
    }
    if (event.source === 'api') {
      return
    }

    const runtimeEnvironmentId = resolveRuntimeEnvironmentId(context.worktreeId)
    if (isJump && prevPos) {
      editorNavigationHistory.record({
        worktreeId: context.worktreeId,
        filePath: context.filePath,
        relativePath: context.relativePath,
        runtimeEnvironmentId,
        line: prevPos.lineNumber,
        column: prevPos.column,
        mode: context.mode ?? 'edit',
        diffSide: context.diffSide
      })
    }

    editorNavigationHistory.record(
      {
        worktreeId: context.worktreeId,
        filePath: context.filePath,
        relativePath: context.relativePath,
        runtimeEnvironmentId,
        line: event.position.lineNumber,
        column: event.position.column,
        mode: context.mode ?? 'edit',
        diffSide: context.diffSide
      },
      { forceNewEntry: isJump }
    )
  })

  return () => {
    cursorSub.dispose()
  }
}

/** Navigates Back or Forward in the active worktree's editor cursor history. */
export function navigateEditorHistory(
  direction: 'back' | 'forward',
  editorInstance: Monaco.editor.ICodeEditor,
  context: HistoryEditorContext | null
): boolean {
  if (!context?.worktreeId || !context.filePath) {
    return false
  }
  // During an in-flight cross-file restore, keep the committed `state.current` instead of reading an unrevealed line 1.
  const suppressLivePos = pendingRestoreScope?.worktreeId === context.worktreeId
  const pos = suppressLivePos ? null : editorInstance.getPosition()
  const liveCurrent: EditorNavigationLocation | null = pos
    ? {
        worktreeId: context.worktreeId,
        filePath: context.filePath,
        relativePath: context.relativePath,
        runtimeEnvironmentId: resolveRuntimeEnvironmentId(context.worktreeId),
        line: pos.lineNumber,
        column: pos.column,
        mode: context.mode ?? 'edit',
        diffSide: context.diffSide
      }
    : null

  const target =
    direction === 'back'
      ? editorNavigationHistory.back(context.worktreeId, liveCurrent)
      : editorNavigationHistory.forward(context.worktreeId, liveCurrent)
  if (!target) {
    return false
  }

  const sameTarget =
    areSameFilePaths(target.filePath, context.filePath) &&
    (target.mode ?? 'edit') === (context.mode ?? 'edit') &&
    (target.diffSide ?? 'modified') === (context.diffSide ?? 'modified')
  if (sameTarget) {
    editorNavigationHistory.runRestoring(() => {
      const nextPos = { lineNumber: target.line, column: target.column }
      editorInstance.setPosition(nextPos)
      editorInstance.revealPositionInCenterIfOutsideViewport(nextPos)
      editorInstance.focus()
    })
    return true
  }

  const state = useAppStore.getState()
  if (target.mode === 'diff') {
    const openDiff = state.openFiles.find(
      (file) =>
        file.worktreeId === target.worktreeId &&
        areSameFilePaths(file.filePath, target.filePath) &&
        file.mode === 'diff'
    )
    if (openDiff) {
      clearPendingNavigationRestore()
      state.setActiveFile(openDiff.id, target.worktreeId)
      return true
    }
  }

  beginCrossFileRestore(target.worktreeId, target.filePath)
  const language = detectLanguage(target.relativePath)
  const fileId = state.openFile(
    {
      filePath: target.filePath,
      relativePath: target.relativePath,
      worktreeId: target.worktreeId,
      runtimeEnvironmentId: target.runtimeEnvironmentId,
      language,
      mode: 'edit'
    },
    {
      focusEditor: true,
      suppressActiveRuntimeFallback: target.runtimeEnvironmentId === null
    }
  )
  if (language === 'markdown') {
    state.setMarkdownViewMode(fileId, 'source')
  }
  state.setPendingEditorReveal({
    fileId,
    filePath: target.filePath,
    line: target.line,
    column: target.column,
    matchLength: 0,
    lfPosition: true,
    onApplied: clearPendingNavigationRestore
  })
  return true
}
