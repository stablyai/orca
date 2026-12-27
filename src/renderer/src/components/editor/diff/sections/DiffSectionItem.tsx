import { afterDiffModelEdit } from './diff-section-bom-history'
import { pathSpellingMatcher } from '#shared/git/status/git-path-decoration'
import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { NO_RESOURCE_EVIDENCE } from '@/lib/workspace/ownership/workspace-copy-owner'
import { useDiffCommentView } from '../../../diff-comments/use-diff-comment-owner'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DiffOnMount } from '@monaco-editor/react'
import type { editor as monacoEditor } from 'monaco-editor'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useEditorTypography } from '@/lib/editor/appearance/use-editor-typography'
import { useDiffCommentDecorator } from '../../../diff-comments/useDiffCommentDecorator'
import type { SubmittedDiffComment } from '../../../diff-comments/diff-comment-view-zone-entry'
import { applyDiffEditorLineNumberOptions } from '../monaco-view/diff-editor-line-number-options'
import { DiffSectionHeader } from './DiffSectionHeader'
import { isDiffComment } from '@/lib/source-control/review/comments/diff-comment-compat'
import {
  installEditorSaveShortcut,
  installMonacoEditorFindShortcut
} from '../../commands/editor-shortcuts'
import { DiffSectionBody } from './DiffSectionBody'
import { useDiffSectionLayoutMetrics } from './useDiffSectionLayoutMetrics'
import { getLiveDiffSectionRenderLimit } from './diff-section-live-render-limit'
import { useDiffSectionFallbackCleanup } from './useDiffSectionFallbackCleanup'
import { submitDiffSectionComment } from './diff-section-comment-submit'
import type { DiffSectionItemProps } from './diff-section-item-props'
import { useDiffSectionModelLifecycle } from './use-diff-section-model-lifecycle'
import { hasLayoutBox } from '@/lib/list-interaction/virtualized-hidden-row-measurement'
import { Collapse } from '@/components/ui/collapse'
import { DiffSectionSaveConflictBar } from './DiffSectionSaveConflictBar'
import { onDiffModelEdit, useDiffModelLineEnding } from '../monaco-view/diff-model-line-ending'
import { diffFileText } from '../monaco-view/diff-model-file-text'
import {
  diffSectionHasBom,
  diffSectionSavedContent,
  isEditableDiffSection
} from './diff-section-types'
import { currentGitDiscardCount } from '../../autosave/editor-autosave-holds'
import { isEditorContentAtBaseline } from '../../model-lifetime/buffer-text/editor-content-dirty-state'
import { appStoreActions } from '@/store/actions'
import { useMonacoGitBlame } from '../../blame/use-monaco-git-blame'
import { clearBlameOnFocus } from '../../blame/git-blame-line-store'

export const DiffSectionItem = memo(function DiffSectionItem({
  section,
  index,
  isBranchMode,
  sideBySide,
  isDark,
  sectionHeight,
  worktreeId,
  noteSource = NO_RESOURCE_EVIDENCE,
  draftScope,
  blameFileId = '',
  newModelLineEnding = null,
  loadSection,
  loadDeferredSection,
  retrySection,
  toggleSection,
  openSection,
  openSectionTitle,
  onOpenPreview,
  previewTarget,
  renderHeaderTrailingContent,
  imageUploadAddress,
  onAddLineComment,
  addLineCommentLabel,
  addLineCommentPlaceholder,
  inlineComments,
  getCommentableLineNumbers,
  setSectionHeights,
  setSections,
  modifiedEditorsRef,
  handleSectionSaveRef
}: DiffSectionItemProps): React.JSX.Element {
  const diffTypography = useEditorTypography('diff')
  const diffWordWrap = useAppStoreKey('settings', (settings) => settings?.diffWordWrap)
  const diffShowWhitespace = useAppStoreKey('settings', (settings) => settings?.diffShowWhitespace)
  // One read: the stable notes array and the copy it belongs to; filter below so unrelated writes don't invalidate.
  const { owner: commentOwner, comments: allDiffComments } = useDiffCommentView(
    worktreeId,
    noteSource
  )
  const addDiffComment = appStoreActions.addDiffComment
  const deleteDiffComment = appStoreActions.deleteDiffComment
  const updateDiffComment = appStoreActions.updateDiffComment
  const scrollToDiffCommentId = useAppStoreKey('scrollToDiffCommentId')
  const setScrollToDiffCommentId = appStoreActions.setScrollToDiffCommentId
  const diffComments = useMemo(() => {
    const matchesPath = pathSpellingMatcher(
      section.path,
      lazyWorktreeHostFoldsUnicodeSpellings(worktreeId ?? null)
    )
    return (allDiffComments ?? []).filter((c) => isDiffComment(c) && matchesPath(c.filePath))
  }, [allDiffComments, section.path, worktreeId])
  const language = detectLanguage(section.path)
  const isEditable = isEditableDiffSection(section)
  // Monaco reuses a live model by path. Working-tree rows share one so unsaved edits stay in step.
  const modelScope = section.area ? '' : draftScope
  const modelPathBase = useMemo(
    () =>
      `diff-section:${encodeURIComponent(worktreeId ?? 'review')}:${encodeURIComponent(modelScope)}:${encodeURIComponent(section.key)}:${section.contentGeneration ?? 0}`,
    [modelScope, section.contentGeneration, section.key, worktreeId]
  )

  const [modifiedEditor, setModifiedEditor] = useState<monacoEditor.ICodeEditor | null>(null)
  useDiffModelLineEnding(isEditable ? modifiedEditor : null, newModelLineEnding, language)
  useMonacoGitBlame({ mountedEditor: modifiedEditor, fileId: blameFileId, isDiff: true, section })
  const diffEditorRef = useRef<monacoEditor.IStandaloneDiffEditor | null>(null)
  const [lineChanges, setLineChanges] = useState<monacoEditor.ILineChange[] | null>(null)
  const commentableLineNumbers = useMemo(
    () => getCommentableLineNumbers?.(section, lineChanges),
    [getCommentableLineNumbers, section, lineChanges]
  )
  const lineNumberOptionsSubRef = useRef<{ dispose: () => void } | null>(null)
  const hasLineCommentAction = Boolean(worktreeId || onAddLineComment)

  const { disposeDiffModels } = useDiffSectionModelLifecycle({
    modelPathBase,
    collapsed: section.collapsed
  })

  const { lineStats, sectionBodyHeight, useIntrinsicImageHeight, isLargeDiffLimited } =
    useDiffSectionLayoutMetrics({
      section,
      sectionHeight
    })

  // Forward only this section’s scroll target to avoid waking unrelated decorators.
  const pendingScrollForThisSection = useMemo(() => {
    if (!scrollToDiffCommentId) {
      return null
    }
    return diffComments.some((c) => c.id === scrollToDiffCommentId) ? scrollToDiffCommentId : null
  }, [scrollToDiffCommentId, diffComments])

  const handleCreateComment = useCallback(
    async ({ body, ...target }: SubmittedDiffComment): Promise<boolean> => {
      return submitDiffSectionComment({
        owner: commentOwner,
        addDiffComment,
        body,
        onAddLineComment,
        target,
        section,
        worktreeId
      })
    },
    [commentOwner, addDiffComment, onAddLineComment, section, worktreeId]
  )

  useDiffCommentDecorator({
    draftKey: `${draftScope}\0${section.key}`,
    imageUploadAddress,
    captureCreateComment: !onAddLineComment,
    commentOwner,
    editor: hasLineCommentAction ? modifiedEditor : null,
    monacoModelIdentity: `${modelPathBase}:modified`,
    filePath: section.path,
    worktreeId: worktreeId ?? '',
    comments: inlineComments ?? (worktreeId ? diffComments : []),
    commentableLineNumbers,
    addButtonLabel: addLineCommentLabel,
    addNoteShortcutEnabled: hasLineCommentAction,
    onCreateComment: handleCreateComment,
    draftPlaceholder: addLineCommentPlaceholder,
    draftSubmitLabel: addLineCommentLabel,
    canOpenDraft: !isLargeDiffLimited && (commentOwner !== null || Boolean(onAddLineComment)),
    onDeleteComment: (id) => {
      if (worktreeId) {
        void (commentOwner && deleteDiffComment(commentOwner, id))
      }
    },
    onUpdateComment: worktreeId
      ? (id, body) =>
          commentOwner ? updateDiffComment(commentOwner, id, body) : Promise.resolve(false)
      : undefined,
    pendingScrollCommentId: pendingScrollForThisSection,
    onPendingScrollConsumed: () => setScrollToDiffCommentId(null)
  })

  useEffect(() => {
    const diffEditor = diffEditorRef.current
    if (!diffEditor) {
      return
    }
    lineNumberOptionsSubRef.current?.dispose()
    lineNumberOptionsSubRef.current = applyDiffEditorLineNumberOptions(diffEditor, sideBySide)
    return () => {
      lineNumberOptionsSubRef.current?.dispose()
      lineNumberOptionsSubRef.current = null
    }
  }, [sideBySide])

  useDiffSectionFallbackCleanup({
    disposeDiffModels,
    index,
    isLargeDiffLimited,
    setSectionHeights
  })

  const handleMount: DiffOnMount = (editor, _monaco) => {
    diffEditorRef.current = editor
    lineNumberOptionsSubRef.current?.dispose()
    lineNumberOptionsSubRef.current = applyDiffEditorLineNumberOptions(editor, sideBySide)
    const modified = editor.getModifiedEditor()
    const original = editor.getOriginalEditor()
    original.onDidFocusEditorText(() =>
      clearBlameOnFocus({ ownerId: original.getId(), fileId: blameFileId })
    )

    // Wait for Monaco’s hidden-region layout; earlier full-file measurements make virtualized rows jump on remount.
    let diffLayoutReady = false
    let pendingHeightFrame: number | null = null
    const updateHeight = (): void => {
      // Zero-width side-by-side editors fall back to inline and report an incorrect taller height.
      if (!hasLayoutBox(editor.getContainerDomNode())) {
        return
      }
      const contentHeight = editor.getModifiedEditor().getContentHeight()
      setSectionHeights((prev) => {
        if (prev[index] === contentHeight) {
          return prev
        }
        return { ...prev, [index]: contentHeight }
      })
    }
    const requestHeightUpdate = (): void => {
      if (pendingHeightFrame !== null) {
        return
      }
      pendingHeightFrame = window.requestAnimationFrame(() => {
        pendingHeightFrame = null
        updateHeight()
      })
    }
    const markDiffLayoutReady = (): void => {
      diffLayoutReady = true
      if (getCommentableLineNumbers) {
        setLineChanges(editor.getLineChanges())
      }
      requestHeightUpdate()
    }
    const contentSizeSub = modified.onDidContentSizeChange(() => {
      if (diffLayoutReady) {
        requestHeightUpdate()
      }
    })
    const diffUpdateSub = editor.onDidUpdateDiff(markDiffLayoutReady)
    if (editor.getLineChanges() !== null) {
      markDiffLayoutReady()
    }

    setModifiedEditor(modified)
    // Monaco disposes inner editors on unmount; clear state so decorators and drafts cannot retain a disposed instance.
    modified.onDidDispose(() => {
      contentSizeSub.dispose()
      diffUpdateSub.dispose()
      if (pendingHeightFrame !== null) {
        window.cancelAnimationFrame(pendingHeightFrame)
        pendingHeightFrame = null
      }
      lineNumberOptionsSubRef.current?.dispose()
      lineNumberOptionsSubRef.current = null
      diffEditorRef.current = null
      if (modifiedEditorsRef.current.get(index) === modified) {
        modifiedEditorsRef.current.delete(index)
      }
      setModifiedEditor(null)
      setLineChanges(null)
      disposeDiffModels()
    })

    if (!isEditable) {
      return
    }

    modifiedEditorsRef.current.set(index, modified)
    const cleanupSaveShortcut = installEditorSaveShortcut(modified.getContainerDomNode(), () =>
      handleSectionSaveRef.current(index)
    )
    const cleanupOriginalFindShortcut = installMonacoEditorFindShortcut(original)
    const cleanupModifiedFindShortcut = installMonacoEditorFindShortcut(modified)
    const modelContentSub = onDiffModelEdit(modified, (event) => {
      const text = modified.getValue()
      const model = modified.getModel()
      if (!model) {
        return
      }
      const version = model.getAlternativeVersionId()
      const typedAtGitDiscardCount = currentGitDiscardCount()
      setSections((prev) => {
        let changed = false
        const next = prev.map((s, i) => {
          if (i !== index) {
            return s
          }

          const bom = afterDiffModelEdit(
            s.bom ?? { present: diffSectionHasBom(s) },
            model.id,
            version,
            text,
            event
          )
          const current = diffFileText(diffSectionSavedContent(s), text, bom.present)
          // Monaco holds a file with one line ending throughout, so an undone edit in a file that
          // mixes them never matches the loaded text exactly. Compare the way editor tabs do.
          const dirty = !isEditorContentAtBaseline(
            current,
            s.diffResult?.kind === 'text'
              ? s.diffResult
              : { content: s.modifiedContent, isBinary: false },
            false
          )
          if (s.modifiedContent === current && s.dirty === dirty && s.bom === bom) {
            return s
          }

          changed = true
          // Virtualized rows unmount offscreen; retain drafts in section state beyond Monaco’s lifetime.
          return {
            ...s,
            modifiedContent: current,
            bom,
            dirty,
            typedAtGitDiscardCount,
            largeDiffRenderLimit: getLiveDiffSectionRenderLimit({
              section: s,
              modifiedEditor: modified,
              modifiedContent: current
            })
          }
        })
        return changed ? next : prev
      })
    })
    modified.onDidDispose(() => {
      // Dispose shortcut bridges and model subscriptions with their owning diff instance.
      cleanupSaveShortcut()
      cleanupOriginalFindShortcut()
      cleanupModifiedFindShortcut()
      modelContentSub.dispose()
    })
  }

  useEffect(() => {
    loadSection(index)
  }, [index, loadSection])
  const sectionPreviewTarget = previewTarget?.(section) ?? null

  return (
    <div className="border-b border-border">
      <DiffSectionHeader
        path={section.path}
        dirty={section.dirty}
        collapsed={section.collapsed}
        added={lineStats?.added ?? 0}
        removed={lineStats?.removed ?? 0}
        onToggle={() => toggleSection(index)}
        onOpenSection={(event) => {
          event.stopPropagation()
          openSection(index)
        }}
        openSectionTitle={openSectionTitle}
        preview={
          onOpenPreview && sectionPreviewTarget
            ? { target: sectionPreviewTarget, onOpen: () => onOpenPreview(section, index) }
            : undefined
        }
        trailingContent={renderHeaderTrailingContent?.(section, index)}
      />

      <Collapse open={Boolean(section.saveConflict)}>
        <DiffSectionSaveConflictBar
          onReload={() => retrySection(index)}
          onOverwrite={() => void handleSectionSaveRef.current(index, 'overwrite')}
        />
      </Collapse>
      <Collapse open={!section.collapsed}>
        <DiffSectionBody
          key={modelPathBase}
          section={section}
          index={index}
          sectionBodyHeight={sectionBodyHeight}
          useIntrinsicImageHeight={useIntrinsicImageHeight}
          isBranchMode={isBranchMode}
          sideBySide={sideBySide}
          isDark={isDark}
          language={language}
          modelPathBase={modelPathBase}
          isEditable={isEditable}
          typography={diffTypography}
          diffWordWrap={diffWordWrap}
          diffShowWhitespace={diffShowWhitespace}
          onRetrySection={retrySection}
          onLoadDeferredSection={loadDeferredSection ?? loadSection}
          onSaveLimitedDiff={() => void handleSectionSaveRef.current(index)}
          onMount={handleMount}
        />
      </Collapse>
    </div>
  )
})
