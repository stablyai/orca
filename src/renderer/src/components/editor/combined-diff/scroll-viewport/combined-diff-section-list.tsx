import { lazyWorktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { countPathSpellings } from '../../../../../../shared/git/status/git-path-decoration'
import { combinedDiffViewportAttributes, combinedDiffRowAttributes } from './combined-diff-viewport'
import type React from 'react'
import { useCallback, useMemo } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { joinGitFilePath } from '@/lib/path'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { worktreeRelativeRepoPath } from '#shared/git/nested-repo/nested-repo-paths'
import type { DiffComment } from '../../../../../../shared/file-review/diff-comment-types'
import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'
import { DiffSectionItem } from '../../diff/sections/DiffSectionItem'
import type { DiffSectionItemProps } from '../../diff/sections/diff-section-item-props'
import { DiffNotesSendMenu } from '../../diff/review/DiffNotesSendMenu'
import { diffSectionPreviewTarget } from '../../diff/sections/diff-section-preview'
import { isEditableDiffSection, type DiffSection } from '../../diff/sections/diff-section-types'
import { useTranslate } from '@/i18n/use-translate'
import { useOpenFileNewModelLineEnding } from '../../model-lifetime/buffer-text/editor-new-model-line-ending'

export function CombinedDiffSectionList({
  activeGroupId,
  canOpenWorkspaceFileBrowserForPath,
  commentOwner,
  diffCommentsForWorktree,
  file,
  handleSectionSaveRef,
  isAllMode,
  isBranchMode,
  isCommitMode,
  isDark,
  loadSection,
  loadDeferredSection,
  markDirectScrollInput,
  modifiedEditorsRef,
  onScrollbarPointerDown,
  openSection,
  openSectionPreview,
  retrySection,
  scrollbarTrackRef,
  scrollbarThumbRef,
  sectionHeights,
  sections,
  setScrollContainerRef,
  setSectionHeights,
  setSections,
  sideBySide,
  skippedConflictNotice,
  toggleSection,
  virtualizer
}: {
  activeGroupId: string | undefined
  canOpenWorkspaceFileBrowserForPath: (path: string) => boolean
  commentOwner: DiffCommentOwner | null
  diffCommentsForWorktree: DiffComment[]
  file: OpenFile
  handleSectionSaveRef: DiffSectionItemProps['handleSectionSaveRef']
  isAllMode: boolean
  isBranchMode: boolean
  isCommitMode: boolean
  isDark: boolean
  loadSection: (index: number) => void
  loadDeferredSection: (index: number) => void
  markDirectScrollInput: () => void
  modifiedEditorsRef: DiffSectionItemProps['modifiedEditorsRef']
  onScrollbarPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
  openSection: (index: number) => void
  openSectionPreview: (section: DiffSection) => void
  retrySection: (index: number) => void
  scrollbarTrackRef: React.RefObject<HTMLDivElement | null>
  scrollbarThumbRef: React.RefObject<HTMLDivElement | null>
  sectionHeights: Record<number, number>
  sections: DiffSection[]
  setScrollContainerRef: (node: HTMLDivElement | null) => void
  setSectionHeights: React.Dispatch<React.SetStateAction<Record<number, number>>>
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
  sideBySide: boolean
  skippedConflictNotice: React.ReactNode
  toggleSection: (index: number) => void
  virtualizer: Virtualizer<HTMLDivElement, Element>
}): React.JSX.Element {
  const t = useTranslate()
  const hasEditableSection = useMemo(() => sections.some(isEditableDiffSection), [sections])
  const newModelLineEnding = useOpenFileNewModelLineEnding(hasEditableSection ? file.id : undefined)
  // Index comments once by file instead of rescanning all worktree comments per visible row.
  const getCommentCount = useMemo(
    () =>
      countPathSpellings(
        diffCommentsForWorktree.map((comment) => comment.filePath),
        lazyWorktreeHostFoldsUnicodeSpellings(file.worktreeId)
      ),
    [diffCommentsForWorktree, file.worktreeId]
  )
  const previewTarget = useCallback(
    (section: DiffSection) =>
      diffSectionPreviewTarget({
        path: section.path,
        status: section.status,
        isCommitSurface: isCommitMode,
        canOpenWorkspaceFileBrowser: canOpenWorkspaceFileBrowserForPath(
          joinGitFilePath(file.filePath, section.path)
        )
      }),
    [canOpenWorkspaceFileBrowserForPath, file.filePath, isCommitMode]
  )
  // Notes are worktree-relative; a nested repo's commit sections are relative to that repo.
  const repoSubpath = isCommitMode ? file.commitCompare?.repoSubpath : undefined
  const renderHeaderTrailingContent = useCallback(
    (section: DiffSection) => {
      const notePath = worktreeRelativeRepoPath(repoSubpath, section.path)
      const fileNoteCount = getCommentCount(notePath)
      return fileNoteCount > 0 ? (
        <DiffNotesSendMenu
          owner={commentOwner}
          worktreeId={file.worktreeId}
          groupId={activeGroupId ?? file.worktreeId}
          comments={diffCommentsForWorktree}
          filePath={notePath}
          showFileScope
          triggerClassName="p-0.5 can-hover:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100"
        />
      ) : null
    },
    [
      activeGroupId,
      commentOwner,
      diffCommentsForWorktree,
      file.worktreeId,
      getCommentCount,
      repoSubpath
    ]
  )

  return (
    <div className="relative min-w-0 flex-1">
      <div
        {...combinedDiffViewportAttributes}
        ref={setScrollContainerRef}
        tabIndex={-1}
        className="combined-diff-scroll-container h-full overflow-auto pr-5 outline-none scrollbar-editor"
        onWheel={markDirectScrollInput}
        onTouchMove={markDirectScrollInput}
      >
        {skippedConflictNotice}
        <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
          {virtualizer.getVirtualItems().map((virtualItem) => {
            const section = sections[virtualItem.index]
            if (!section) {
              return null
            }

            return (
              <div
                key={virtualItem.key}
                data-index={virtualItem.index}
                {...combinedDiffRowAttributes}
                data-combined-diff-section-key={section.key}
                ref={virtualizer.measureElement}
                className="absolute left-0 top-0 w-full"
                // Position with top: transforms create containing blocks that make sticky headers jump.
                style={{ top: `${virtualItem.start - virtualizer.options.scrollMargin}px` }}
              >
                <DiffSectionItem
                  section={section}
                  index={virtualItem.index}
                  isBranchMode={isBranchMode}
                  sideBySide={sideBySide}
                  isDark={isDark}
                  sectionHeight={sectionHeights[virtualItem.index]}
                  worktreeId={file.worktreeId}
                  repoSubpath={repoSubpath}
                  noteSource={file}
                  draftScope={file.id}
                  newModelLineEnding={newModelLineEnding}
                  loadSection={loadSection}
                  loadDeferredSection={loadDeferredSection}
                  retrySection={retrySection}
                  toggleSection={toggleSection}
                  openSection={openSection}
                  openSectionTitle={
                    isAllMode || isBranchMode || isCommitMode || section.status === 'deleted'
                      ? t('auto.components.editor.CombinedDiffViewer.openDiff', 'Open diff')
                      : t(
                          'auto.components.editor.CombinedDiffViewer.openInEditor',
                          'Open in editor'
                        )
                  }
                  onOpenPreview={openSectionPreview}
                  previewTarget={previewTarget}
                  setSectionHeights={setSectionHeights}
                  setSections={setSections}
                  modifiedEditorsRef={modifiedEditorsRef}
                  handleSectionSaveRef={handleSectionSaveRef}
                  renderHeaderTrailingContent={renderHeaderTrailingContent}
                />
              </div>
            )
          })}
        </div>
      </div>
      <div
        ref={scrollbarTrackRef}
        aria-hidden="true"
        className="absolute inset-y-1 right-1 z-20 w-4 cursor-default rounded bg-muted/15 pl-1"
        style={{ display: 'none' }}
        onPointerDown={onScrollbarPointerDown}
      >
        <div
          ref={scrollbarThumbRef}
          data-combined-diff-scrollbar-thumb
          className="absolute left-1 right-0 rounded bg-muted-foreground/30"
        />
      </div>
    </div>
  )
}
