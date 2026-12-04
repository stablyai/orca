import type { EditorGet, EditorSet } from '../types/editor-set-get'

import type { EditorViewMode, MarkdownViewMode } from '../types/open-file'
import type { MarkdownDefaultViewMode } from '../../../../../../shared/editor/markdown/markdown-default-view-mode'
import { markdownViewModesForNewDefault } from '../markdown/markdown-default-view-mode-action'
import { clampMarkdownTocPanelWidth } from '../../../../../../shared/editor/markdown/markdown-toc-panel-width'
import {
  clampCombinedDiffFileTreeWidth,
  COMBINED_DIFF_FILE_TREE_DEFAULT_WIDTH
} from '../../../../../../shared/source-control/diff/combined-diff-file-tree-width'

/**
 * A notebook tab's live Source session, remembered by the identity of the text it last saved so
 * it outlives the editor panel. Never persisted; the text itself is not kept.
 */
export type NotebookSourceSession = {
  filePath: string
  /** Hex SHA-256 of the saved text's UTF-8 bytes. */
  sha256: string
  utf8Bytes: number
}

export type EditorViewState = {
  markdownViewMode: Record<string, MarkdownViewMode>
  setMarkdownViewMode: (fileId: string, mode: MarkdownViewMode) => void
  /** Keyed by tab (file) id; cleared on leaving Source, on close and when the text changes. */
  notebookSourceSessions: Record<string, NotebookSourceSession>
  setNotebookSourceSession: (fileId: string, session: NotebookSourceSession | null) => void
  setMarkdownDefaultViewMode: (mode: MarkdownDefaultViewMode) => void
  markdownRichModeSizeOverride: Record<string, boolean>
  setMarkdownRichModeSizeOverride: (fileId: string, enabled: boolean) => void
  editorViewMode: Record<string, EditorViewMode>
  setEditorViewMode: (fileId: string, mode: EditorViewMode) => void
  markdownFrontmatterVisible: Record<string, boolean>
  setMarkdownFrontmatterVisible: (fileId: string, visible: boolean) => void
  markdownTableOfContentsVisible: Record<string, boolean>
  setMarkdownTableOfContentsVisible: (fileId: string, visible: boolean) => void
  markdownTocPanelWidth: number
  setMarkdownTocPanelWidth: (width: number) => void
  combinedDiffFileTreeWidth: number
  setCombinedDiffFileTreeWidth: (width: number) => void
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record }
  delete next[key]
  return next
}

/** The record without the closing tabs' entries. */
export function omitFileIds<T>(
  record: Record<string, T>,
  closing: ReadonlySet<string>
): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([fileId]) => !closing.has(fileId)))
}

export function createEditorViewState(set: EditorSet, get: EditorGet): EditorViewState {
  return {
    markdownViewMode: {},
    setMarkdownViewMode: (fileId, mode) =>
      set((s) => ({
        markdownViewMode: { ...s.markdownViewMode, [fileId]: mode },
        // Leaving Source ends a notebook's Source session.
        ...(mode !== 'source' && fileId in s.notebookSourceSessions
          ? { notebookSourceSessions: withoutKey(s.notebookSourceSessions, fileId) }
          : {})
      })),
    notebookSourceSessions: {},
    setNotebookSourceSession: (fileId, session) =>
      set((s) =>
        session
          ? { notebookSourceSessions: { ...s.notebookSourceSessions, [fileId]: session } }
          : fileId in s.notebookSourceSessions
            ? { notebookSourceSessions: withoutKey(s.notebookSourceSessions, fileId) }
            : s
      ),
    setMarkdownDefaultViewMode: (mode) => {
      set((s) => ({ markdownViewMode: markdownViewModesForNewDefault(s, mode) }))
      void get().updateSettings({ markdownDefaultViewMode: mode })
    },
    markdownRichModeSizeOverride: {},
    setMarkdownRichModeSizeOverride: (fileId, enabled) =>
      set((s) => {
        // Why: default is false — delete rather than store it so the record stays minimal.
        if (!enabled) {
          if (!(fileId in s.markdownRichModeSizeOverride)) {
            return s
          }
          const next = { ...s.markdownRichModeSizeOverride }
          delete next[fileId]
          return { markdownRichModeSizeOverride: next }
        }
        return {
          markdownRichModeSizeOverride: { ...s.markdownRichModeSizeOverride, [fileId]: true }
        }
      }),
    editorViewMode: {},
    setEditorViewMode: (fileId, mode) =>
      set((s) => {
        // Why: default is 'edit' — delete rather than store it so the record stays minimal and hydration round-trips cleanly.
        if (mode === 'edit') {
          if (!(fileId in s.editorViewMode)) {
            return s
          }
          const next = { ...s.editorViewMode }
          delete next[fileId]
          return { editorViewMode: next }
        }
        return { editorViewMode: { ...s.editorViewMode, [fileId]: mode } }
      }),
    markdownFrontmatterVisible: {},
    setMarkdownFrontmatterVisible: (fileId, visible) =>
      set((s) => {
        // Why: don't persist the default value; delete instead so the map carries only overrides and hydration round-trips cleanly.
        if (visible) {
          if (!(fileId in s.markdownFrontmatterVisible)) {
            return s
          }
          const next = { ...s.markdownFrontmatterVisible }
          delete next[fileId]
          return { markdownFrontmatterVisible: next }
        }
        return { markdownFrontmatterVisible: { ...s.markdownFrontmatterVisible, [fileId]: false } }
      }),
    markdownTableOfContentsVisible: {},
    setMarkdownTableOfContentsVisible: (fileId, visible) =>
      set((s) => {
        if (!visible) {
          if (!(fileId in s.markdownTableOfContentsVisible)) {
            return s
          }
          const next = { ...s.markdownTableOfContentsVisible }
          delete next[fileId]
          return { markdownTableOfContentsVisible: next }
        }
        return {
          markdownTableOfContentsVisible: {
            ...s.markdownTableOfContentsVisible,
            [fileId]: true
          }
        }
      }),
    markdownTocPanelWidth: 240,
    setMarkdownTocPanelWidth: (width) =>
      set((s) => ({
        markdownTocPanelWidth: clampMarkdownTocPanelWidth(width, undefined, s.markdownTocPanelWidth)
      })),
    combinedDiffFileTreeWidth: COMBINED_DIFF_FILE_TREE_DEFAULT_WIDTH,
    setCombinedDiffFileTreeWidth: (width) =>
      set((s) => ({
        combinedDiffFileTreeWidth: clampCombinedDiffFileTreeWidth(
          width,
          undefined,
          s.combinedDiffFileTreeWidth
        )
      }))
  }
}
