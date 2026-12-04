import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { editor, IRange } from 'monaco-editor'
import type { useContextualCopySetup } from '../contextual-copy/useContextualCopySetup'
import type { MonacoContentSyncMode } from '../model-lifetime/buffer-text/monaco-content-sync'
import type { MarkdownDocLinkDecorationController } from '../markdown-source-tools/monaco/monaco-markdown-doc-link-decorations'
import type { MonacoMarkdownSelectionAnnotationTarget } from '../markdown-source-tools/monaco/monaco-markdown-selection-annotation'
import type { MarkdownCommentPopoverState } from '../markdown-source-tools/monaco/use-monaco-markdown-annotations'
import type { EditorFilesSlice } from '@/store/slices/editor/types/editor-files-slice'

export type MonacoEditorPropsRef = MutableRefObject<{
  relativePath: string
  language: string
  // Save may be async; the Vim `:wq`/`:x` path awaits the returned outcome before closing.
  onSave: (content: string) => void | Promise<boolean>
  onContentChange: (content: string) => void
  // fileId + closeFile back the Vim `:q`/`:q!`/`:wq` close routed to the focused editor's tab.
  fileId: string
  closeFile: EditorFilesSlice['closeFile']
}>

export type MonacoEditorMountParams = {
  modelOwnerKey?: string
  fileId: string
  filePath: string
  viewStateKey: string
  viewStateId: string | undefined
  // Why: a read-only mirror of another tab's id must not move that tab's cursor line or take its reveals.
  passiveMirror?: boolean
  worktreeId: string | undefined
  autoHeight: boolean
  autoHeightLineHeight: number
  editorRef: MutableRefObject<editor.IStandaloneCodeEditor | null>
  editorContainerRef: MutableRefObject<HTMLDivElement | null>
  languageRef: MutableRefObject<string>
  propsRef: MonacoEditorPropsRef
  readOnlyRef: MutableRefObject<boolean>
  scrollThrottleTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>
  unregisterFileSearchSelectionRef: MutableRefObject<(() => void) | null>
  setMountedEditor: Dispatch<SetStateAction<editor.IStandaloneCodeEditor | null>>
  setAutoHeightContentHeight: Dispatch<SetStateAction<number | null>>
  setEditorCursorLine: (fileId: string, line: number) => void
  setupCopy: ReturnType<typeof useContextualCopySetup>['setupCopy']
  queueReveal: (
    editorInstance: editor.IStandaloneCodeEditor,
    line: number,
    column: number,
    matchLength: number,
    onApplied?: () => void,
    canApply?: () => boolean
  ) => void
  contentSync: {
    contentRef: MutableRefObject<string>
    lastSyncedContentRef: MutableRefObject<string>
    contentSyncModeRef: MutableRefObject<MonacoContentSyncMode>
    isApplyingProgrammaticContentRef: MutableRefObject<boolean>
  }
  decorations: {
    markdownDocLinkDecorationsRef: MutableRefObject<MarkdownDocLinkDecorationController | null>
    conflictDecorationsRef: MutableRefObject<editor.IEditorDecorationsCollection | null>
    updateMarkdownCompletionDocuments: () => void
  }
  annotations: {
    commentPopoverRef: MutableRefObject<MarkdownCommentPopoverState | null>
    shouldShowMarkdownAnnotationsRef: MutableRefObject<boolean>
    setCommentPopover: Dispatch<SetStateAction<MarkdownCommentPopoverState | null>>
    setSelectionAnnotationTarget: Dispatch<
      SetStateAction<MonacoMarkdownSelectionAnnotationTarget | null>
    >
  }
  gutterMenu: {
    setGutterMenuOpen: Dispatch<SetStateAction<boolean>>
    setGutterMenuPoint: Dispatch<SetStateAction<{ x: number; y: number }>>
    setGutterMenuLine: Dispatch<SetStateAction<number>>
    setGutterMenuSelection: Dispatch<SetStateAction<IRange | null>>
  }
}
