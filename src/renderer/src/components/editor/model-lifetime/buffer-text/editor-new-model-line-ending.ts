import { useCallback, useEffect } from 'react'
import type { editor } from 'monaco-editor'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  resolveNewModelLineEnding,
  type EditorLineEnding
} from '#shared/editor/saving/editor-end-of-line'
import { resolveEditorFileHostPlatform } from '../identity/editor-file-host-platform'
import {
  isExistingFileModel,
  markExistingFileModel
} from '@/lib/editor/monaco/existing-file-line-ending'
import {
  beginProgrammaticContentSync,
  endProgrammaticContentSync,
  isProgrammaticContentSyncInFlight
} from './monaco-programmatic-sync'

/** Why: the editor's built-in [shellscript] default is LF and outranks the global choice. */
export function keepsEditorDefaultLineEnding(language: string): boolean {
  return language === 'shellscript'
}

/** The ending one-line models of this open file's host take, before any per-language exception. */
function resolveOpenFileNewModelLineEnding(
  state: AppState,
  statuses: RuntimeStatuses,
  fileId: string
): EditorLineEnding | null {
  const file = state.openFiles?.find((entry) => entry.id === fileId)
  if (!file) {
    return null
  }
  const setting = state.settings?.editorEndOfLine
  return resolveNewModelLineEnding({
    setting,
    // Explicit LF/CRLF needs no host lookup.
    hostPlatform:
      setting === 'lf' || setting === 'crlf'
        ? null
        : resolveEditorFileHostPlatform(state, statuses, file)
  })
}

/** One read of an open file's new-model ending, shared by every diff model shown for it. */
export function useOpenFileNewModelLineEnding(fileId: string | undefined): EditorLineEnding | null {
  const selectLineEnding = useCallback(
    (state: AppState, statuses: RuntimeStatuses): EditorLineEnding | null =>
      fileId ? resolveOpenFileNewModelLineEnding(state, statuses, fileId) : null,
    [fileId]
  )
  return useAppStoreWithHostStatuses(selectLineEnding)
}

type LineEndingModel = Pick<
  editor.ITextModel,
  'getLineCount' | 'getEOL' | 'setEOL' | 'onDidChangeContent' | 'isDisposed'
>

/**
 * Sets the ending of a model that has at most one line. A model with line breaks is never
 * converted: its text and undo history already carry its ending.
 */
export function applyNewModelLineEnding(
  model: LineEndingModel,
  lineEnding: EditorLineEnding | null,
  modelKey: string
): void {
  if (
    !lineEnding ||
    isExistingFileModel(model) ||
    model.getLineCount() > 1 ||
    model.getEOL() === lineEnding
  ) {
    return
  }
  // A one-line switch changes no text or undo offsets; keep its event from marking the file dirty.
  beginProgrammaticContentSync(modelKey)
  try {
    // Literal EndOfLineSequence values (LF = 0, CRLF = 1) keep this free of the Monaco runtime.
    model.setEOL(lineEnding === '\r\n' ? 1 : 0)
  } finally {
    endProgrammaticContentSync(modelKey)
  }
}

/** Applies the ending now and again whenever an edit (such as Undo) leaves one line. */
export function trackNewModelLineEnding(
  model: LineEndingModel,
  lineEnding: EditorLineEnding | null,
  modelKey: string
): { dispose(): void } {
  // Mount-time breaks came from disk or an outside write; emptying the file must not switch them.
  if (model.getLineCount() > 1) {
    markExistingFileModel(model)
  }
  return subscribeNewModelLineEnding(model, lineEnding, modelKey)
}

function subscribeNewModelLineEnding(
  model: LineEndingModel,
  lineEnding: EditorLineEnding | null,
  modelKey: string
): { dispose(): void } {
  applyNewModelLineEnding(model, lineEnding, modelKey)
  let disposed = false
  const subscription = model.onDidChangeContent(() => {
    if (isProgrammaticContentSyncInFlight(modelKey) && model.getLineCount() > 1) {
      markExistingFileModel(model)
      return
    }
    // Why deferred: re-entrant edits would reach later listeners out of order.
    queueMicrotask(() => {
      if (!disposed && !model.isDisposed()) {
        applyNewModelLineEnding(model, lineEnding, modelKey)
      }
    })
  })
  return {
    dispose() {
      disposed = true
      subscription.dispose()
    }
  }
}

export function useNewModelLineEnding(
  mountedEditor: Pick<editor.IStandaloneCodeEditor, 'getModel'> | null,
  modelUri: string,
  fileId: string,
  language: string
): void {
  const model = mountedEditor?.getModel()
  const activeModel = model && model.uri.toString() === modelUri ? model : null
  const selectLineEnding = useCallback(
    (state: AppState, statuses: RuntimeStatuses): EditorLineEnding | null => {
      if (
        !activeModel ||
        isExistingFileModel(activeModel) ||
        keepsEditorDefaultLineEnding(language)
      ) {
        return null
      }
      return resolveOpenFileNewModelLineEnding(state, statuses, fileId)
    },
    [activeModel, fileId, language]
  )
  const lineEnding = useAppStoreWithHostStatuses(selectLineEnding)
  useEffect(() => {
    if (activeModel && activeModel.getLineCount() > 1) {
      markExistingFileModel(activeModel)
    }
  }, [activeModel, modelUri])
  useEffect(() => {
    if (!activeModel) {
      return
    }
    const tracker = subscribeNewModelLineEnding(activeModel, lineEnding, modelUri)
    return () => tracker.dispose()
  }, [activeModel, modelUri, lineEnding])
}
