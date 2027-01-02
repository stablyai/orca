import { pathSpellingMatcher } from '#shared/git/status/git-path-decoration'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { NO_RESOURCE_EVIDENCE } from '@/lib/workspace/ownership/workspace-copy-owner'
import { useDiffCommentView } from '../../../diff-comments/use-diff-comment-owner'
import { diffCommentOwnerKey } from '@/store/slices/diff-comments/diff-comment-owner'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DiffEditor, type DiffOnMount } from '@monaco-editor/react'
import type { IDisposable, editor } from 'monaco-editor'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useContextualCopySetup } from '../../contextual-copy/useContextualCopySetup'
import { useDiffCommentDecorator } from '../../../diff-comments/useDiffCommentDecorator'
import type { SubmittedDiffComment } from '../../../diff-comments/diff-comment-view-zone-entry'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { applyDiffEditorLineNumberOptions } from './diff-editor-line-number-options'
import { isDiffComment } from '@/lib/source-control/review/comments/diff-comment-compat'
import {
  installEditorSaveShortcut,
  installMonacoDiffHistoryBindings,
  installMonacoEditorFindShortcut,
  registerDiffNavigationContexts
} from '../../commands/editor-shortcuts'
import { LargeDiffFallback } from '../large-files/LargeDiffFallback'
import { getLargeDiffRenderLimit } from '#shared/source-control/diff/large-diff-render-limit'
import { useDiffViewerLargeDiffLifecycle } from '../large-files/useDiffViewerLargeDiffLifecycle'
import { useDiffViewerFirstChangeAutoScroll } from './useDiffViewerFirstChangeAutoScroll'
import { getDiffViewerLargeDiffSaveAction } from '../large-files/diff-viewer-large-diff-save-action'
import type { DiffViewerProps } from './diff-viewer-props'
import { syncDiffEditorOriginalWordWrap } from './diff-editor-word-wrap-options'
import { restoreAndFocusMountedDiffEditor, snapshotDiffViewState } from './diff-view-state-restore'
import { useDiffEditorRegistration } from '../review/diff-navigation-context'
import { preserveDiffViewStateAcrossModelSwaps } from './diff-model-swap-view-state'
import { MONACO_CARD_INSET_CLASS } from '../../monaco/monaco-surface-insets'
import { VimStatusBar } from '../../monaco/VimStatusBar'
import { usePluginSyntaxLanguage } from '../../monaco/use-plugin-syntax-language'
import { applyModelLanguage } from '@/lib/monaco-languages/plugin-syntax-editor-options'
import { markdownModelLanguage } from '@/lib/monaco-languages/register-markdown'
import { useMonacoTheme } from '@/lib/editor/appearance/use-monaco-theme'
import { wholeFileDiffTintClass } from './whole-file-diff-tint'
import {
  syncKeptDiffModelsOnMount,
  useDiffModelContentUpdate
} from './diff-kept-model-content-sync'
import {
  onDiffModelEdit,
  useDiffModelDiskLineEnding,
  useDiffModelLineEnding
} from './diff-model-line-ending'
import { useMonacoGitBlame } from '../../blame/use-monaco-git-blame'
import { useOpenFileNewModelLineEnding } from '../../model-lifetime/buffer-text/editor-new-model-line-ending'
import { useDiffViewerEditorOptions } from './use-diff-viewer-editor-options'
import { useDiffViewerOptionSync } from './use-diff-viewer-option-sync'
import { diffModelContents } from './diff-model-file-text'
import { appStoreActions } from '@/store/actions'
import { useEditorAutoFocusOwnerRef } from '../../commands/editor-command-owner-context'
import { useMountedEditorPendingFocus } from '../../commands/pending-editor-focus-request'

export default function DiffViewer({
  modelKey,
  modelOwnerKey,
  viewStateId,
  originalModelKey,
  modifiedModelKey,
  originalContent,
  modifiedContent,
  savedContent,
  language: coreLanguage,
  filePath,
  relativePath,
  sideBySide,
  editable,
  worktreeId,
  noteSource = NO_RESOURCE_EVIDENCE,
  onAddLineComment,
  commentableLineNumbers,
  addLineCommentLabel,
  addLineCommentPlaceholder,
  onContentChange,
  onSave,
  largeDiffRenderLimit,
  largeDiffSaveContentAvailable,
  disposeModelsOnUnmount = false
}: DiffViewerProps): React.JSX.Element {
  const t = useTranslate()
  const autoFocusOwnerRef = useEditorAutoFocusOwnerRef()
  const diffWordWrap = useAppStoreKey('settings', (settings) => settings?.diffWordWrap)
  const monacoTheme = useMonacoTheme()
  // One read: the stable notes array and the copy it belongs to; filter below so unrelated writes don't invalidate.
  const { owner: commentOwner, comments: allDiffComments } = useDiffCommentView(
    worktreeId,
    noteSource
  )
  const { addDiffComment, deleteDiffComment, updateDiffComment, setScrollToDiffCommentId } =
    appStoreActions
  const language = usePluginSyntaxLanguage(filePath, coreLanguage)
  const scrollToDiffCommentId = useAppStoreKey('scrollToDiffCommentId')
  const diffComments = useMemo(() => {
    const matchesPath = pathSpellingMatcher(
      relativePath,
      lazyWorktreeHostFoldsUnicodeSpellings(worktreeId ?? null)
    )
    return (allDiffComments ?? []).filter((c) => isDiffComment(c) && matchesPath(c.filePath))
  }, [allDiffComments, relativePath, worktreeId])

  const diffEditorRef = useRef<editor.IStandaloneDiffEditor | null>(null)
  const { registerDiffEditor, unregisterDiffEditor } = useDiffEditorRegistration()
  const lineNumberOptionsSubRef = useRef<{ dispose: () => void } | null>(null)
  const wordWrapOptionsSubRef = useRef<{ dispose: () => void } | null>(null)
  const diffHistoryCleanupRef = useRef<(() => void) | null>(null)
  const wordWrapMountFrameRef = useRef(0)
  const diffWordWrapRef = useRef(diffWordWrap)
  useLayoutEffect(() => {
    diffWordWrapRef.current = diffWordWrap
  }, [diffWordWrap])
  const [modifiedEditor, setModifiedEditor] = useState<editor.IStandaloneCodeEditor | null>(null)
  const editableFileId = editable ? modelOwnerKey : undefined
  const newModelLineEnding = useOpenFileNewModelLineEnding(editableFileId)
  useDiffModelLineEnding(editable ? modifiedEditor : null, newModelLineEnding, language)
  useDiffModelDiskLineEnding(modifiedEditor, editableFileId, modifiedContent)
  useMonacoGitBlame({ mountedEditor: modifiedEditor, fileId: modelOwnerKey ?? '', isDiff: true })
  useEffect(() => {
    const models = diffEditorRef.current?.getModel()
    applyModelLanguage([models?.original, models?.modified], language, filePath)
  }, [modifiedEditor, language, filePath])
  useEffect(() => {
    const diffEditor = diffEditorRef.current
    if (!diffEditor || !modifiedEditor || !worktreeId) {
      return
    }
    return registerDiffNavigationContexts(diffEditor, { worktreeId, filePath, relativePath })
  }, [modifiedEditor, worktreeId, filePath, relativePath, modelKey, modelOwnerKey])

  const renderLimit = useMemo(
    () => largeDiffRenderLimit ?? getLargeDiffRenderLimit({ originalContent, modifiedContent }),
    [largeDiffRenderLimit, originalContent, modifiedContent]
  )
  const hasLineCommentAction = Boolean(worktreeId || onAddLineComment)

  // Forward only owned notes so viewers cannot race to acknowledge another surface’s request.
  const pendingScrollForThisViewer = useMemo(() => {
    if (!worktreeId || !scrollToDiffCommentId) {
      return null
    }
    return diffComments.some((c) => c.id === scrollToDiffCommentId) ? scrollToDiffCommentId : null
  }, [scrollToDiffCommentId, diffComments, worktreeId])

  // A draft keeps its captured owner across a same-tab rename but saves under the file's current path.
  const contents = diffModelContents(originalContent, modifiedContent, savedContent)
  useDiffModelContentUpdate(
    editable && !renderLimit.limited ? modifiedEditor : null,
    modelKey,
    contents.modelText
  )
  const props = { relativePath, language, onSave, onContentChange, ...contents }
  const propsRef = useRef(props)
  useLayoutEffect(() => {
    propsRef.current = props
  })
  const handleCreateComment = useCallback(
    async ({
      lineNumber,
      startLine,
      body,
      selectedText
    }: SubmittedDiffComment): Promise<boolean> => {
      if (onAddLineComment) {
        return onAddLineComment({ lineNumber, startLine, body })
      }
      if (!worktreeId) {
        return false
      }
      const result = await (commentOwner
        ? addDiffComment(commentOwner, {
            worktreeId,
            filePath: propsRef.current.relativePath,
            source: 'diff',
            selectedText,
            startLine,
            lineNumber,
            body,
            side: 'modified'
          })
        : null)
      if (!result) {
        toast.error(
          translate('auto.components.editor.diffCommentSaveFailed', 'Failed to save comment')
        )
      }
      return Boolean(result)
    },
    [commentOwner, addDiffComment, onAddLineComment, worktreeId]
  )

  // Only local diffs can edit notes; gate the decorator on a valid comment target.
  useDiffCommentDecorator({
    // An edit tab's id can be a bare path, which copies on two hosts share.
    draftKey:
      modelOwnerKey && commentOwner
        ? `${diffCommentOwnerKey(commentOwner)}\0${modelOwnerKey}`
        : undefined,
    captureCreateComment: !onAddLineComment,
    commentOwner,
    editor: hasLineCommentAction ? modifiedEditor : null,
    monacoModelIdentity: modifiedModelKey ?? modelKey,
    filePath: relativePath,
    worktreeId: worktreeId ?? '',
    comments: worktreeId ? diffComments : [],
    commentableLineNumbers,
    addButtonLabel: addLineCommentLabel,
    addNoteShortcutEnabled: hasLineCommentAction,
    onCreateComment: handleCreateComment,
    draftPlaceholder: addLineCommentPlaceholder,
    draftSubmitLabel: addLineCommentLabel,
    // Notes of an unknown copy can't be added to; hosted review comments have no local copy.
    canOpenDraft: !renderLimit.limited && (commentOwner !== null || Boolean(onAddLineComment)),
    onDeleteComment: (id) => {
      if (worktreeId) {
        void (commentOwner && deleteDiffComment(commentOwner, id))
      }
    },
    onUpdateComment: worktreeId
      ? (id, body) =>
          commentOwner ? updateDiffComment(commentOwner, id, body) : Promise.resolve(false)
      : undefined,
    pendingScrollCommentId: pendingScrollForThisViewer,
    onPendingScrollConsumed: () => setScrollToDiffCommentId(null)
  })

  // Note navigation scrolls after the cached restore; end the settle window so it can't pull the view back.
  const viewStateRestoreRef = useRef<IDisposable | null>(null)
  useEffect(() => {
    if (pendingScrollForThisViewer) {
      viewStateRestoreRef.current?.dispose()
    }
  }, [pendingScrollForThisViewer, modifiedEditor])

  useDiffViewerFirstChangeAutoScroll({
    diffEditorRef,
    modifiedEditor,
    modelKey,
    pendingScrollCommentId: pendingScrollForThisViewer
  })

  const handleEnterLargeDiffFallback = useCallback(() => {
    // Fallback disposes Monaco; clear refs before decorators or save handlers can use them.
    lineNumberOptionsSubRef.current?.dispose()
    lineNumberOptionsSubRef.current = null
    cancelAnimationFrame(wordWrapMountFrameRef.current)
    wordWrapOptionsSubRef.current?.dispose()
    wordWrapOptionsSubRef.current = null
    diffHistoryCleanupRef.current?.()
    diffHistoryCleanupRef.current = null
    viewStateRestoreRef.current = null
    // Capture the exact instance before clearing; unregister ignores stale identities.
    const fallenBackEditor = diffEditorRef.current
    diffEditorRef.current = null
    if (fallenBackEditor) {
      unregisterDiffEditor(fallenBackEditor)
    }
    setModifiedEditor(null)
  }, [unregisterDiffEditor])

  const { setupCopy, toastNode } = useContextualCopySetup()

  const currentDiffModelPaths = useDiffViewerLargeDiffLifecycle({
    limited: renderLimit.limited,
    modelKey,
    modelOwnerKey,
    originalModelKey,
    modifiedModelKey,
    diffEditorRef,
    onEnterFallback: handleEnterLargeDiffFallback
  })

  const handleMount: DiffOnMount = useCallback(
    (diffEditor, monaco) => {
      diffEditorRef.current = diffEditor
      registerDiffEditor(diffEditor)
      // Monaco applies its inline wrap override after mount when width is known.
      wordWrapMountFrameRef.current = requestAnimationFrame(() => {
        if (diffEditorRef.current !== diffEditor) {
          return
        }
        wordWrapOptionsSubRef.current?.dispose()
        wordWrapOptionsSubRef.current = syncDiffEditorOriginalWordWrap(
          diffEditor,
          diffWordWrapRef.current
        )
      })
      lineNumberOptionsSubRef.current?.dispose()
      lineNumberOptionsSubRef.current = applyDiffEditorLineNumberOptions(diffEditor, sideBySide)

      const originalEditor = diffEditor.getOriginalEditor()
      const modifiedEditor = diffEditor.getModifiedEditor()
      modifiedEditor.onDidDispose(() => {
        if (diffEditorRef.current !== diffEditor) {
          return
        }
        cancelAnimationFrame(wordWrapMountFrameRef.current)
        lineNumberOptionsSubRef.current?.dispose()
        lineNumberOptionsSubRef.current = null
        wordWrapOptionsSubRef.current?.dispose()
        wordWrapOptionsSubRef.current = null
        diffHistoryCleanupRef.current?.()
        diffHistoryCleanupRef.current = null
        viewStateRestoreRef.current = null
        unregisterDiffEditor(diffEditor)
        diffEditorRef.current = null
        setModifiedEditor(null)
      })
      diffEditor.onDidDispose(preserveDiffViewStateAcrossModelSwaps(diffEditor).dispose)
      // Before the content listener attaches, so reconciling never reads as a user edit.
      syncKeptDiffModelsOnMount(diffEditor, propsRef)

      setupCopy(originalEditor, monaco, filePath, propsRef)
      setupCopy(modifiedEditor, monaco, filePath, propsRef)
      diffHistoryCleanupRef.current?.()
      diffHistoryCleanupRef.current = installMonacoDiffHistoryBindings(diffEditor)
      setModifiedEditor(modifiedEditor)

      if (editable) {
        const readText = () => propsRef.current.fileText(modifiedEditor.getValue())
        const cleanupSaveShortcut = installEditorSaveShortcut(
          modifiedEditor.getContainerDomNode(),
          () => propsRef.current.onSave?.(readText())
        )
        const cleanupOriginalFindShortcut = installMonacoEditorFindShortcut(originalEditor)
        const cleanupModifiedFindShortcut = installMonacoEditorFindShortcut(modifiedEditor)
        const modelContentSub = onDiffModelEdit(modifiedEditor, () =>
          propsRef.current.onContentChange?.(readText())
        )
        modifiedEditor.onDidDispose(() => {
          // Shortcut bridges and model subscriptions belong to this diff instance.
          cleanupSaveShortcut()
          cleanupOriginalFindShortcut()
          cleanupModifiedFindShortcut()
          modelContentSub.dispose()
        })
      }
      // Restore cursor/selection alongside scroll and focus only when this mount owns focus.
      viewStateRestoreRef.current = restoreAndFocusMountedDiffEditor({
        diffEditor,
        editable: Boolean(editable),
        modelKey,
        modelOwnerKey,
        viewStateId,
        worktreeId,
        autoFocusOwnerRef
      })
    },
    [
      autoFocusOwnerRef,
      editable,
      setupCopy,
      modelKey,
      modelOwnerKey,
      viewStateId,
      worktreeId,
      filePath,
      sideBySide,
      registerDiffEditor,
      unregisterDiffEditor
    ]
  )

  const focusMountedDiffEditor = useCallback(
    () => (editable ? diffEditorRef.current?.getModifiedEditor() : diffEditorRef.current)?.focus(),
    [editable]
  )
  useMountedEditorPendingFocus({
    mounted: modifiedEditor !== null && !renderLimit.limited,
    fileId: modelOwnerKey ?? modelKey,
    worktreeId,
    viewStateId: viewStateId ?? modelKey,
    autoFocusOwnerRef,
    focus: focusMountedDiffEditor
  })
  useLayoutEffect(
    () => () => snapshotDiffViewState(diffEditorRef.current, modelKey, modelOwnerKey, viewStateId),
    [modelKey, modelOwnerKey, viewStateId]
  )
  useDiffViewerOptionSync({
    diffEditorRef,
    wordWrapMountFrameRef,
    lineNumberOptionsSubRef,
    wordWrapOptionsSubRef,
    sideBySide,
    diffWordWrap,
    transientModelKey: disposeModelsOnUnmount ? modelKey : null
  })
  const editorOptions = useDiffViewerEditorOptions(language, editable, sideBySide, diffWordWrap)

  return (
    // Why: the overview ruler column is unpainted; it shows this editor surface, not the app's.
    <div
      data-editor-monaco-surface={renderLimit.limited ? undefined : 'true'}
      className={`flex flex-col flex-1 min-h-0 ${renderLimit.limited ? '' : MONACO_CARD_INSET_CLASS}`}
    >
      <div className="flex-1 min-h-0 relative">
        {renderLimit.limited ? (
          <LargeDiffFallback
            filePath={relativePath}
            renderLimit={renderLimit}
            action={getDiffViewerLargeDiffSaveAction(
              {
                editable,
                modifiedContent,
                onSave,
                saveContentAvailable: largeDiffSaveContentAvailable
              },
              t
            )}
          />
        ) : (
          <DiffEditor
            height="100%"
            className={wholeFileDiffTintClass(originalContent, modifiedContent)}
            language={markdownModelLanguage(language, filePath)}
            original={originalContent}
            modified={contents.modelText}
            theme={monacoTheme}
            loading={t('auto.components.editor.EditorContent.b2735221f5', 'Loading...')}
            onMount={handleMount}
            // Tab-owned models preserve modified undo across Changes-mode HEAD rotations.
            originalModelPath={currentDiffModelPaths.originalModelPath}
            modifiedModelPath={currentDiffModelPaths.modifiedModelPath}
            keepCurrentOriginalModel
            keepCurrentModifiedModel
            options={editorOptions}
          />
        )}
      </div>
      {editable && !renderLimit.limited && modifiedEditor && onSave && (
        <VimStatusBar
          editor={modifiedEditor}
          onSave={onSave}
          getFileText={() => contents.fileText(modifiedEditor.getValue())}
        />
      )}
      {toastNode}
    </div>
  )
}
