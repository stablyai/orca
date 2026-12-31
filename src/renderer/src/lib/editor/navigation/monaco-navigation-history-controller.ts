import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { editorModelRegistry } from '../monaco/editor-model-registry'
import { areSameFilePaths } from './definition-candidate-ranking'
import { getNavigationModelContext } from './monaco-navigation-context'
import { editorNavigationHistory, type EditorNavigationLocation } from './navigation-history'

type HistoryEditor = Pick<
  Monaco.editor.ICodeEditor,
  'getPosition' | 'setPosition' | 'revealPositionInCenterIfOutsideViewport' | 'focus'
>

type HistoryEditorContext = {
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

export function clearPendingNavigationRestore(scope?: typeof pendingRestoreScope): void {
  if (scope !== undefined && pendingRestoreScope !== scope) {
    return
  }
  pendingRestoreScope = null
  if (pendingRestoreTimer !== null) {
    window.clearTimeout(pendingRestoreTimer)
    pendingRestoreTimer = null
  }
}

function beginCrossFileRestore(worktreeId: string, filePath: string) {
  clearPendingNavigationRestore()
  const scope = (pendingRestoreScope = { worktreeId, filePath })
  // Safety expiry in case the target editor was already mounted and no reveal callback fired.
  pendingRestoreTimer = window.setTimeout(() => clearPendingNavigationRestore(scope), 500)
  return scope
}

let historyReveal: {
  reveal: PendingEditorReveal
  visit: Readonly<EditorNavigationLocation>
} | null = null

// Left in the store, a superseded reveal would move the file's next mount to the old line.
function clearSupersededReveal(): void {
  if (!historyReveal || editorNavigationHistory.isCurrentVisit(historyReveal.visit)) {
    return
  }
  const { pendingEditorReveal, setPendingEditorReveal } = useAppStore.getState()
  if (pendingEditorReveal === historyReveal.reveal) {
    setPendingEditorReveal(null)
  }
  historyReveal = null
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
    source === 'editor.action.gotoLine' ||
    source.startsWith('code.') ||
    source.includes('Definition')
  )
}

/** Extracts 1-based line, column, and highlight span from a Monaco range or position. */
export function extractTargetCoords(
  selectionOrPosition: Monaco.IRange | Monaco.IPosition | undefined,
  fallback: { line: number; column: number; matchLength: number }
): { line: number; column: number; matchLength: number } {
  const line =
    selectionOrPosition && 'startLineNumber' in selectionOrPosition
      ? selectionOrPosition.startLineNumber
      : (selectionOrPosition?.lineNumber ?? fallback.line)
  const column =
    selectionOrPosition && 'startColumn' in selectionOrPosition
      ? selectionOrPosition.startColumn
      : (selectionOrPosition?.column ?? fallback.column)
  const selectedSpan =
    selectionOrPosition &&
    'startLineNumber' in selectionOrPosition &&
    selectionOrPosition.startLineNumber === selectionOrPosition.endLineNumber
      ? selectionOrPosition.endColumn - selectionOrPosition.startColumn
      : 0
  return { line, column, matchLength: selectedSpan > 0 ? selectedSpan : fallback.matchLength }
}

/** Captures the active Monaco editor's cursor location for Back/Forward history origin tracking. */
export function buildEditorOriginLocation(
  source: Monaco.editor.ICodeEditor
): EditorNavigationLocation | null {
  const sourceModel = source.getModel()
  const sourceContext = sourceModel ? getNavigationModelContext(sourceModel.uri.toString()) : null
  const sourcePos = source.getPosition()
  if (!sourceContext || !sourcePos) {
    return null
  }
  return {
    worktreeId: sourceContext.worktreeId,
    filePath: sourceContext.filePath,
    relativePath: sourceContext.relativePath,
    runtimeEnvironmentId: resolveRuntimeEnvironmentId(sourceContext.worktreeId),
    line: sourcePos.lineNumber,
    column: sourcePos.column,
    mode: sourceContext.mode ?? 'edit',
    diffSide: sourceContext.diffSide
  }
}

/** Handles same-file definition/Peek jumps while skipping duplicate history entries on unused declarations. */
export function openSameFileNavigationJump(
  source: Monaco.editor.ICodeEditor,
  selectionOrPosition?: Monaco.IRange | Monaco.IPosition
): boolean {
  const origin = buildEditorOriginLocation(source)
  if (!origin || !selectionOrPosition) {
    return false
  }
  const { line, column } = extractTargetCoords(selectionOrPosition, {
    line: origin.line,
    column: origin.column,
    matchLength: 0
  })
  const word = source
    .getModel()
    ?.getWordAtPosition({ lineNumber: origin.line, column: origin.column })
  const sameWord =
    origin.line === line &&
    (origin.column === column ||
      (Boolean(word) && column >= word!.startColumn && column <= word!.endColumn))
  if (!sameWord) {
    recordNavigationHistoryJump(origin, { ...origin, line, column })
  }
  editorNavigationHistory.runRestoring(() => {
    const pos = { lineNumber: line, column }
    source.setPosition(pos)
    source.revealPositionInCenterIfOutsideViewport(pos)
    source.focus()
  })
  return true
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
  clearSupersededReveal()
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
    clearSupersededReveal()
  })

  return () => {
    cursorSub.dispose()
  }
}

/** Navigates Back or Forward in the active worktree's editor cursor history. */
export function navigateEditorHistory(
  direction: 'back' | 'forward',
  editorInstance: HistoryEditor,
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
  clearSupersededReveal()

  const sameFile =
    areSameFilePaths(target.filePath, context.filePath) &&
    (target.mode ?? 'edit') === (context.mode ?? 'edit')
  const restore = (editor: HistoryEditor): boolean => {
    editorNavigationHistory.runRestoring(() => {
      const nextPos = { lineNumber: target.line, column: target.column }
      editor.setPosition(nextPos)
      editor.revealPositionInCenterIfOutsideViewport(nextPos)
      editor.focus()
    })
    return true
  }
  if (sameFile && (target.diffSide ?? 'modified') === (context.diffSide ?? 'modified')) {
    return restore(editorInstance)
  }

  const state = useAppStore.getState()
  if (target.mode === 'diff') {
    const openDiffs = state.openFiles.filter(
      (file) =>
        file.worktreeId === target.worktreeId &&
        areSameFilePaths(file.filePath, target.filePath) &&
        file.mode === 'diff'
    )
    const [openDiff] = openDiffs
    if (openDiff) {
      clearPendingNavigationRestore()
      state.setActiveFile(openDiff.id, target.worktreeId)
      if (sameFile && openDiffs.length === 1) {
        const diff = editorModelRegistry
          .get()
          ?.editor.getDiffEditors()
          .find(
            (widget) =>
              widget.getOriginalEditor() === editorInstance ||
              widget.getModifiedEditor() === editorInstance
          )
        if (diff && diff.getOriginalEditor().getLayoutInfo().contentWidth > 0) {
          return restore(
            target.diffSide === 'original' ? diff.getOriginalEditor() : diff.getModifiedEditor()
          )
        }
      }
      return true
    }
  }

  const { filePath, relativePath, worktreeId, runtimeEnvironmentId, line, column } = target
  const restoreScope = beginCrossFileRestore(worktreeId, filePath)
  const language = detectLanguage(relativePath)
  const opened = state.openFile(
    { filePath, relativePath, worktreeId, runtimeEnvironmentId, language, mode: 'edit' },
    {
      focusEditor: true,
      suppressActiveRuntimeFallback: runtimeEnvironmentId === null,
      requireSelectionForResult: true
    }
  )
  const clearRestore = () => clearPendingNavigationRestore(restoreScope)
  const reveal = (fileId: string | undefined): void => {
    if (!fileId || !editorNavigationHistory.isCurrentVisit(target)) {
      return clearRestore()
    }
    if (target.mode === 'diff') {
      const { openFiles, editorViewMode } = useAppStore.getState()
      const source = openFiles.find((file) => file.id === fileId)
      if (source && source.mode !== 'edit') {
        return clearRestore()
      }
      // Another window may have taken the file, and Changes view still reports a diff. Keep the visit identity.
      if (source && editorViewMode[fileId] !== 'changes') {
        Object.assign(target, {
          filePath: source.filePath,
          relativePath: source.relativePath,
          mode: 'edit',
          diffSide: undefined
        } satisfies Partial<EditorNavigationLocation>)
        restoreScope.filePath = source.filePath
      }
    }
    if (lineRevealNeedsSourceView(restoreScope.filePath, language)) {
      state.setMarkdownViewMode(fileId, 'source')
    }
    const pendingReveal: PendingEditorReveal = {
      fileId,
      filePath: restoreScope.filePath,
      line,
      column,
      matchLength: 0,
      lfPosition: true,
      onApplied: clearRestore
    }
    historyReveal = { reveal: pendingReveal, visit: target }
    state.setPendingEditorReveal(pendingReveal)
  }
  void (typeof opened === 'string' ? reveal(opened) : opened.then(reveal))
  return true
}
