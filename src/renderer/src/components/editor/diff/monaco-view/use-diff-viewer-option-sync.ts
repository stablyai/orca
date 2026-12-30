import { useEffect, type MutableRefObject, type RefObject } from 'react'
import type { editor } from 'monaco-editor'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { applyDiffEditorLineNumberOptions } from './diff-editor-line-number-options'
import {
  disposeUnattachedMonacoModelsByPathPrefixes,
  forgetDiffViewerModelPaths,
  getDiffViewerMonacoModelPathPrefixes
} from './diff-monaco-model-disposal'
import { syncDiffEditorOriginalWordWrap } from './diff-editor-word-wrap-options'

/** Re-applies diff line-number and word-wrap options, and cleans up transient dialog models on unmount. */
export function useDiffViewerOptionSync(params: {
  diffEditorRef: RefObject<editor.IStandaloneDiffEditor | null>
  wordWrapMountFrameRef: MutableRefObject<number>
  lineNumberOptionsSubRef: MutableRefObject<{ dispose: () => void } | null>
  wordWrapOptionsSubRef: MutableRefObject<{ dispose: () => void } | null>
  sideBySide: boolean
  diffWordWrap: boolean | undefined
  transientModelKey?: string | null
}): void {
  const {
    diffEditorRef,
    wordWrapMountFrameRef,
    lineNumberOptionsSubRef,
    wordWrapOptionsSubRef,
    sideBySide,
    diffWordWrap,
    transientModelKey = null
  } = params
  useTransientDiffModelCleanup(transientModelKey ?? '', transientModelKey !== null)
  useEffect(() => {
    const cancelPendingFrame = (): void => cancelAnimationFrame(wordWrapMountFrameRef.current)
    cancelPendingFrame()
    const diffEditor = diffEditorRef.current
    if (!diffEditor) {
      return cancelPendingFrame
    }
    lineNumberOptionsSubRef.current?.dispose()
    const lineNumberSub = applyDiffEditorLineNumberOptions(diffEditor, sideBySide)
    lineNumberOptionsSubRef.current = lineNumberSub
    wordWrapOptionsSubRef.current?.dispose()
    const wordWrapSub = syncDiffEditorOriginalWordWrap(diffEditor, diffWordWrap)
    wordWrapOptionsSubRef.current = wordWrapSub
    return () => {
      cancelPendingFrame()
      lineNumberSub.dispose()
      if (lineNumberOptionsSubRef.current === lineNumberSub) {
        lineNumberOptionsSubRef.current = null
      }
      wordWrapSub.dispose()
      if (wordWrapOptionsSubRef.current === wordWrapSub) {
        wordWrapOptionsSubRef.current = null
      }
    }
  }, [
    diffEditorRef,
    diffWordWrap,
    lineNumberOptionsSubRef,
    sideBySide,
    wordWrapMountFrameRef,
    wordWrapOptionsSubRef
  ])
}

/** Disposes transient compare-dialog Monaco model pairs on unmount after DiffEditor detaches. */
export function useTransientDiffModelCleanup(modelKey: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled) {
      return
    }
    return () => {
      forgetDiffViewerModelPaths(modelKey)
      const { originalModelPathPrefix, modifiedModelPathPrefix } =
        getDiffViewerMonacoModelPathPrefixes(modelKey)
      queueMicrotask(() => {
        const registry = editorModelRegistry.get()
        if (!registry) {
          return
        }
        disposeUnattachedMonacoModelsByPathPrefixes(registry, [
          originalModelPathPrefix,
          modifiedModelPathPrefix
        ])
      })
    }
  }, [enabled, modelKey])
}
