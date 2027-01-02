import React, { useCallback, useRef, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import Editor from '@monaco-editor/react'
import type { editor, IRange } from 'monaco-editor'
import type { MarkdownDocument } from '#shared/file-listing/file-document'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { useAppStore } from '@/store/index'
import { useWorkspaceMemberReason } from '@/lib/bots/use-bot-member-limit'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import '@/lib/editor/monaco/monaco-setup'
import { monacoTypographyOptions } from '@/lib/editor/appearance/editor-typography'
import { useEditorTypography } from '@/lib/editor/appearance/use-editor-typography'
import { useContextualCopySetup } from '../contextual-copy/useContextualCopySetup'
import { MonacoGutterContextMenu } from './MonacoGutterContextMenu'
import { isLinuxUserAgent } from '../../../app-shell/platform/user-agent-platform'
import { MAX_TOKENIZATION_LINE_LENGTH } from '@/lib/monaco-languages/monarch-embed-entry-budget'
import { useEditorBracketColorOptions } from './editor-bracket-color-options'
import { useFileEditorGuideOptions } from './file-editor-guide-options'
import { buildFileEditorWordWrapOptions } from './file-editor-word-wrap-options'
import { resolveFileEditorMinimapEnabled } from '#shared/editor/editor-typography'
import { toEditorModelUri } from '@/lib/editor/monaco/editor-model-uri'
import { getEditorModelOwnerKey } from '@/lib/editor/monaco/editor-model-owner'
import {
  NO_RESOURCE_EVIDENCE,
  type WorkspaceResource
} from '@/lib/workspace/ownership/workspace-copy-owner'
import { getMonacoAutoHeightForContent, isMonacoAutoHeightCapped } from './monaco-auto-height'
import { MONACO_BASE_OPTIONS } from '@/components/editor/monaco/monaco-base-options'
import { monacoFindOptions } from './monaco-find-options'
import { MONACO_CARD_INSET_CLASS, MONACO_TOP_PADDING } from './monaco-surface-insets'
import { useEditorUnicodeHighlightOptions } from './editor-unicode-highlight-options'
import { useMonacoRevealScheduler } from './use-monaco-reveal-scheduler'
import { modelRevealPosition } from './monaco-reveal-range'
import type { MonacoContentSyncMode } from '../model-lifetime/buffer-text/monaco-content-sync'
import { useMonacoContentSyncBridge } from '../model-lifetime/buffer-text/use-monaco-content-sync-bridge'
import { useMonacoMarkdownAnnotations } from '../markdown-source-tools/monaco/use-monaco-markdown-annotations'
import { useMonacoEditorDecorations } from './use-monaco-editor-decorations'
import { useMonacoGitBlame } from '../blame/use-monaco-git-blame'
import { useMonacoEditorMount } from './use-monaco-editor-mount'
import { snapshotMonacoViewState } from './monaco-view-state-persistence'
import { useEditorAutoFocusOwnerRef } from '../commands/editor-command-owner-context'
import { useMountedEditorPendingFocus } from '../commands/pending-editor-focus-request'
import { MonacoMarkdownAnnotationOverlay } from '../markdown-source-tools/monaco/MonacoMarkdownAnnotationOverlay'
import { usePluginSyntaxLanguage } from './use-plugin-syntax-language'
import {
  PLUGIN_SYNTAX_EDITOR_OPTIONS,
  applyModelLanguage
} from '@/lib/monaco-languages/plugin-syntax-editor-options'
import { useMonacoTheme } from '@/lib/editor/appearance/use-monaco-theme'
import { useMonacoNavigationModelContext } from './use-monaco-navigation-model-context'
import { useEditorModelRekeyCarry } from '../model-lifetime/identity/editor-model-rekey-carry'
import { useUnownedEditorModelDisposal } from '../model-lifetime/retention/use-unowned-editor-model-disposal'
import { useNewModelLineEnding } from '../model-lifetime/buffer-text/editor-new-model-line-ending'
import { useTranslate } from '@/i18n/use-translate'
import { JsonSchemaProblems } from './JsonSchemaProblems'
import { VimStatusBar } from './VimStatusBar'
import { appStoreActions } from '@/store/actions'

type MonacoEditorProps = {
  fileId: string
  filePath: string
  viewStateKey: string
  // Why: identifies the pane for explicit open focus handoffs; omit on surfaces that never receive one.
  viewStateId?: string
  relativePath: string
  content: string
  language: string
  onContentChange: (content: string) => void
  onSave: (content: string) => void
  revealLine?: number
  revealColumn?: number
  revealMatchLength?: number
  markdownDocuments?: MarkdownDocument[]
  worktreeId?: string
  /** The open file's tab; its review notes belong to the copy it names. */
  noteSource?: WorkspaceResource
  markdownAnnotationsEnabled?: boolean
  conflictDecorationsEnabled?: boolean
  readOnly?: boolean
  // Why: shows another tab's record read-only; never moves its cursor line or takes its reveals.
  passiveMirror?: boolean
  liveTail?: boolean
  autoHeight?: boolean
}

export default function MonacoEditor({
  fileId,
  filePath,
  viewStateKey,
  viewStateId,
  relativePath,
  content,
  language: coreLanguage,
  onContentChange,
  onSave,
  revealLine,
  revealColumn,
  revealMatchLength,
  markdownDocuments,
  worktreeId,
  noteSource = NO_RESOURCE_EVIDENCE,
  markdownAnnotationsEnabled = false,
  conflictDecorationsEnabled = false,
  readOnly = false,
  passiveMirror = false,
  liveTail = false,
  autoHeight = false
}: MonacoEditorProps): React.JSX.Element {
  const t = useTranslate()
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null)
  const editorContainerRef = useRef<HTMLDivElement | null>(null)
  const [mountedEditor, setMountedEditor] = useState<editor.IStandaloneCodeEditor | null>(null)
  const [autoHeightContentHeight, setAutoHeightContentHeight] = useState<number | null>(null)
  const language = usePluginSyntaxLanguage(filePath, coreLanguage)
  const languageRef = useRef(language)
  useEffect(
    () => applyModelLanguage([mountedEditor?.getModel()], language, filePath),
    [mountedEditor, language, filePath]
  )
  const unregisterFileSearchSelectionRef = useRef<(() => void) | null>(null)
  const { setupCopy, toastNode } = useContextualCopySetup()
  // Cancel pending throttled writes before snapshotting final scroll on unmount.
  const scrollThrottleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const propsRef = useRef({ relativePath, language, onSave, onContentChange })
  const readOnlyRef = useRef(readOnly)
  const readOnlyReason = useWorkspaceMemberReason(readOnly ? (worktreeId ?? null) : null)
  const contentSyncMode: MonacoContentSyncMode =
    readOnly && liveTail ? 'read-only-live-tail' : 'undoable'
  const contentSyncModeRef = useRef<MonacoContentSyncMode>(contentSyncMode)

  const unicodeHighlight = useEditorUnicodeHighlightOptions(language)
  const bracketColorOptions = useEditorBracketColorOptions()
  const guideOptions = useFileEditorGuideOptions()
  const editorWordWrap = useAppStoreKey('settings', (s) => s?.editorWordWrap)
  const minimapEnabled = useAppStoreKey('settings', resolveFileEditorMinimapEnabled)
  const inlineBlameEnabled = useAppStoreKey('settings', (s) => s?.editorInlineBlame === true)
  const selectionClipboard = useAppStoreKey(
    'settings',
    (settings) => settings?.primarySelectionMiddleClickPaste ?? isLinuxUserAgent()
  )
  const { setPendingEditorReveal, setEditorCursorLine } = appStoreActions
  const typography = useEditorTypography()
  const typographyOptions = useMemo(() => monacoTypographyOptions(typography), [typography])
  // Mirrors Monaco's automatic spacing closely enough to size before mount.
  const autoHeightLineHeight = typography.lineHeight || Math.ceil(typography.fontSize * 1.45)
  const unownedModelOwnerKey = useMemo(
    () => JSON.stringify([null, `unresolved:${fileId}`]),
    [fileId]
  )
  const modelOwnerKey = useAppStore((state) => {
    const file = state.openFiles && firstOpenFileById(state.openFiles, fileId)
    return file ? getEditorModelOwnerKey(file, state) : unownedModelOwnerKey
  })
  const modelUri = useMemo(
    () => toEditorModelUri(filePath, modelOwnerKey),
    [filePath, modelOwnerKey]
  )
  useMonacoNavigationModelContext({ mountedEditor, modelUri, worktreeId, filePath, relativePath })
  useEditorModelRekeyCarry(fileId, modelUri)
  useUnownedEditorModelDisposal(modelUri, modelOwnerKey === unownedModelOwnerKey)
  useNewModelLineEnding(mountedEditor, modelUri, fileId, language)
  const estimatedAutoHeight = useMemo(() => {
    if (!autoHeight) {
      return null
    }
    return getMonacoAutoHeightForContent(content, autoHeightLineHeight)
  }, [autoHeight, content, autoHeightLineHeight])
  const renderedEditorHeight = autoHeight
    ? (autoHeightContentHeight ?? estimatedAutoHeight ?? 80)
    : null
  const autoHeightUsesInternalScroll =
    autoHeight && isMonacoAutoHeightCapped(renderedEditorHeight, autoHeightLineHeight)
  // The React wrapper skips first post-remount value sync; reconcile retained models from live contentRef, never the possibly stale lastSyncedContentRef.
  const contentRef = useRef(content)
  // Refresh before this component's later layout effects and paint so sync bridges and event handlers read current props.
  useLayoutEffect(() => {
    languageRef.current = language
    propsRef.current = { relativePath, language, onSave, onContentChange }
    readOnlyRef.current = readOnly
    contentSyncModeRef.current = contentSyncMode
    contentRef.current = content
  })
  const [gutterMenuOpen, setGutterMenuOpen] = useState(false)
  const [gutterMenuPoint, setGutterMenuPoint] = useState({ x: 0, y: 0 })
  const [gutterMenuLine, setGutterMenuLine] = useState(1)
  const [gutterMenuSelection, setGutterMenuSelection] = useState<IRange | null>(null)
  const monacoTheme = useMonacoTheme()

  const { queueReveal, cancelScheduledReveal, clearTransientRevealHighlight } =
    useMonacoRevealScheduler()
  const contentSync = useMonacoContentSyncBridge({
    editorRef,
    mountedEditor,
    content,
    contentRef,
    contentSyncModeRef,
    modelKey: modelUri,
    fileId,
    onContentChange
  })
  const annotations = useMonacoMarkdownAnnotations({
    viewStateKey,
    mountedEditor,
    editorContainerRef,
    relativePath,
    content,
    language,
    worktreeId,
    noteSource,
    markdownAnnotationsEnabled
  })

  const autoFocusOwnerRef = useEditorAutoFocusOwnerRef()
  const focusMountedEditor = useCallback(() => {
    editorRef.current?.focus()
  }, [])
  useMountedEditorPendingFocus({
    mounted: mountedEditor !== null && !passiveMirror,
    fileId,
    worktreeId,
    viewStateId,
    autoFocusOwnerRef,
    focus: focusMountedEditor
  })

  // Layout cleanup precedes the wrapper’s editor disposal, keeping final scroll readable.
  useLayoutEffect(() => {
    return () => {
      // Cancel throttled writes so stale positions cannot overwrite the final snapshot.
      if (scrollThrottleTimerRef.current !== null) {
        clearTimeout(scrollThrottleTimerRef.current)
        scrollThrottleTimerRef.current = null
      }
      snapshotMonacoViewState(editorRef, viewStateKey, fileId, viewStateId)
      cancelScheduledReveal()
      clearTransientRevealHighlight()
      unregisterFileSearchSelectionRef.current?.()
      unregisterFileSearchSelectionRef.current = null
    }
  }, [
    cancelScheduledReveal,
    clearTransientRevealHighlight,
    fileId,
    modelUri,
    viewStateId,
    viewStateKey
  ])

  useMonacoGitBlame({
    mountedEditor,
    fileId,
    passiveMirror,
    inlineEnabled: inlineBlameEnabled
  })

  const decorations = useMonacoEditorDecorations({
    editorRef,
    mountedEditor,
    content,
    language,
    markdownDocuments,
    conflictDecorationsEnabled
  })

  const handleMount = useMonacoEditorMount({
    fileId,
    filePath,
    modelOwnerKey,
    viewStateKey,
    viewStateId,
    passiveMirror,
    worktreeId,
    autoHeight,
    autoHeightLineHeight,
    editorRef,
    editorContainerRef,
    languageRef,
    propsRef,
    readOnlyRef,
    scrollThrottleTimerRef,
    unregisterFileSearchSelectionRef,
    setMountedEditor,
    setAutoHeightContentHeight,
    setEditorCursorLine,
    setupCopy,
    queueReveal,
    contentSync,
    decorations,
    annotations,
    gutterMenu: {
      setGutterMenuOpen,
      setGutterMenuPoint,
      setGutterMenuLine,
      setGutterMenuSelection
    }
  })

  useEffect(() => {
    if (!revealLine || !editorRef.current) {
      return
    }
    const reveal = useAppStore.getState().pendingEditorReveal
    if (reveal?.viewStateId && (reveal.fileId !== fileId || reveal.viewStateId !== viewStateId)) {
      return
    }
    const target = modelRevealPosition(contentRef.current, {
      line: revealLine,
      column: revealColumn ?? 1,
      lfPosition: reveal?.lfPosition
    })
    queueReveal(
      editorRef.current,
      target.line,
      target.column,
      revealMatchLength ?? 0,
      reveal?.diskMatch,
      () => {
        reveal?.onApplied?.()
        // Why: a newer request may arrive during the editor-owned reveal frames.
        if (useAppStore.getState().pendingEditorReveal === reveal) {
          setPendingEditorReveal(null)
        }
      },
      reveal?.canApply
        ? () =>
            useAppStore.getState().pendingEditorReveal === reveal && reveal.canApply?.() !== false
        : undefined,
      () => autoFocusOwnerRef.current
    )
  }, [
    queueReveal,
    revealLine,
    revealColumn,
    revealMatchLength,
    setPendingEditorReveal,
    fileId,
    viewStateId,
    autoFocusOwnerRef
  ])

  // Memoize options so @monaco-editor/react does not call editor.updateOptions() on every keystroke.
  const editorOptions = useMemo(
    () => ({
      ...MONACO_BASE_OPTIONS,
      // This global option also affects diff and Peek; it is defense in depth, not protection from Monarch embedding recursion below the cap.
      maxTokenizationLineLength: MAX_TOKENIZATION_LINE_LENGTH,
      // Monaco 0.55 forcibly disables diff sub-editor minimaps; only file editors honor this setting.
      minimap: { enabled: minimapEnabled },
      scrollBeyondLastLine: false,
      ...PLUGIN_SYNTAX_EDITOR_OPTIONS,
      ...bracketColorOptions,
      ...guideOptions,
      ...buildFileEditorWordWrapOptions(editorWordWrap),
      ...typographyOptions,
      lineNumbers: 'on' as const,
      renderLineHighlight: 'line' as const,
      automaticLayout: true,
      unicodeHighlight,
      tabSize: 2,
      readOnly,
      readOnlyMessage: readOnlyReason ? { value: readOnlyReason } : undefined,
      linkedEditing: !readOnly,
      scrollbar: autoHeight
        ? {
            vertical: autoHeightUsesInternalScroll ? ('auto' as const) : ('hidden' as const),
            handleMouseWheel: autoHeightUsesInternalScroll
          }
        : undefined,
      smoothScrolling: true,
      cursorSmoothCaretAnimation: 'off' as const,
      padding: autoHeight ? { top: 0 } : MONACO_TOP_PADDING,
      find: monacoFindOptions,
      // Monaco owns rendered lines, so its selection clipboard must enforce the app opt-out independently of the global DOM hook.
      selectionClipboard
    }),
    [
      autoHeight,
      autoHeightUsesInternalScroll,
      bracketColorOptions,
      guideOptions,
      editorWordWrap,
      unicodeHighlight,
      minimapEnabled,
      readOnly,
      readOnlyReason,
      selectionClipboard,
      typographyOptions
    ]
  )

  return (
    <div
      ref={editorContainerRef}
      data-editor-monaco-surface={autoHeight ? undefined : 'true'}
      className={
        autoHeight
          ? 'relative'
          : `relative grid h-full grid-cols-1 grid-rows-[minmax(0,1fr)_auto] ${MONACO_CARD_INSET_CLASS}`
      }
      style={renderedEditorHeight === null ? undefined : { height: renderedEditorHeight }}
    >
      <MonacoMarkdownAnnotationOverlay
        shouldShowMarkdownAnnotations={annotations.shouldShowMarkdownAnnotations}
        commentPopover={annotations.commentPopover}
        setCommentPopover={annotations.setCommentPopover}
        selectionAnnotationTarget={annotations.selectionAnnotationTarget}
        setSelectionAnnotationTarget={annotations.setSelectionAnnotationTarget}
        onSubmitMarkdownComment={annotations.handleSubmitMarkdownComment}
      />
      <Editor
        key={modelUri}
        height={renderedEditorHeight === null ? '100%' : `${renderedEditorHeight}px`}
        language={language}
        // Use defaultValue because Orca owns later content sync; controlled values would duplicate setValue.
        defaultValue={content}
        theme={monacoTheme}
        loading={t('auto.components.editor.EditorContent.b2735221f5', 'Loading...')}
        onMount={handleMount}
        options={editorOptions}
        // Build a model URI because the React wrapper’s Uri.parse treats Windows drive letters as schemes.
        path={modelUri}
        // Orca owns cursor/scroll restoration; disable the wrapper’s competing view-state map.
        saveViewState={false}
        keepCurrentModel
      />
      {!readOnly && !autoHeight && mountedEditor && (
        <VimStatusBar editor={mountedEditor} onSave={onSave} />
      )}

      {toastNode}
      {language === 'json' && !autoHeight && <JsonSchemaProblems editor={mountedEditor} />}
      <MonacoGutterContextMenu
        open={gutterMenuOpen}
        onOpenChange={setGutterMenuOpen}
        onRestoreFocus={() => editorRef.current?.focus()}
        getLines={() => editorRef.current?.getModel()?.getLinesContent()}
        point={gutterMenuPoint}
        line={gutterMenuLine}
        selection={gutterMenuSelection}
        fileId={fileId}
        filePath={filePath}
        relativePath={relativePath}
        worktreeId={worktreeId}
      />
    </div>
  )
}
