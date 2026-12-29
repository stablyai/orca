import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import {
  combinedDiffViewportAttributes,
  combinedDiffRowAttributes
} from '@/components/editor/combined-diff/scroll-viewport/combined-diff-viewport'
import React from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { editor as monacoEditor } from 'monaco-editor'
import { DiffSectionItem } from '@/components/editor/diff/sections/DiffSectionItem'
import type { DiffSectionItemProps } from '@/components/editor/diff/sections/diff-section-item-props'
import { useTranslate } from '@/i18n/use-translate'
import { PRFilesListingNotice } from '@/components/github/pr-files-listing-notice'
import { appStoreActions } from '@/store/actions'
import type { DecoratedDiffComment } from '@/components/diff-comments/decorated-diff-comment'
import { CombinedDiffFileTree } from '../../editor/combined-diff/browse-files/combined-diff-file-tree'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import type { CombinedDiffFileTreeEntry } from '../../editor/combined-diff/resolve-changes/combined-diff-section-identity'
import type { GitHubPRFile } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitBranchChangeEntry } from '../../../../../shared/git/diff/git-diff-compare-types'
import { PRFilesCombinedDiffToolbar } from './pr-files-combined-diff-toolbar'

export function PRFilesCombinedDiffBody({
  imageUploadAddress,
  files,
  fileTotal,
  prUrl,
  repoPath,
  repoId,
  draftScope,
  prNumber,
  fileTreeCollapsed,
  allSectionsCollapsed,
  sideBySide,
  setFileTreeCollapsed,
  setAllSectionsCollapsed,
  entries,
  sectionIndexByKey,
  activeTreeSectionKey,
  viewedSectionKeys,
  handleTreeNavigate,
  scrollContainerRef,
  virtualizer,
  sections,
  isDark,
  sectionHeights,
  inlineReviewComments,
  loadSection,
  retrySection,
  toggleSection,
  openFilesOnGitHub,
  renderViewedCheckbox,
  handleAddLineComment,
  setSectionHeights,
  setSections,
  modifiedEditorsRef,
  handleSectionSaveRef,
  getCommentableLineNumbers
}: {
  imageUploadAddress?: GitHubImageIntake['address']
  files: GitHubPRFile[]
  fileTotal: number
  prUrl: string
  repoPath: string
  repoId: string
  draftScope: string
  prNumber: number
  fileTreeCollapsed: boolean
  allSectionsCollapsed: boolean
  sideBySide: boolean
  setFileTreeCollapsed: (next: boolean) => void
  setAllSectionsCollapsed: (next: boolean) => void
  entries: GitBranchChangeEntry[]
  sectionIndexByKey: Map<string, number>
  activeTreeSectionKey: string | null
  viewedSectionKeys: Set<string>
  handleTreeNavigate: (entry: CombinedDiffFileTreeEntry) => void
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  virtualizer: Virtualizer<HTMLDivElement, Element>
  sections: DiffSection[]
  isDark: boolean
  sectionHeights: Record<number, number>
  inlineReviewComments: DecoratedDiffComment[]
  loadSection: (index: number) => void
  retrySection: (index: number) => void
  toggleSection: (index: number) => void
  openFilesOnGitHub: () => void
  renderViewedCheckbox: (section: DiffSection) => React.ReactNode
  handleAddLineComment: (
    section: DiffSection,
    args: { lineNumber: number; startLine?: number; body: string }
  ) => Promise<boolean>
  // Keep this callback stable or every row’s comment decorator is re-keyed.
  getCommentableLineNumbers: DiffSectionItemProps['getCommentableLineNumbers']
  setSectionHeights: React.Dispatch<React.SetStateAction<Record<number, number>>>
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
  modifiedEditorsRef: React.RefObject<Map<number, monacoEditor.IStandaloneCodeEditor>>
  handleSectionSaveRef: React.MutableRefObject<(index: number) => Promise<void>>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden">
      <PRFilesCombinedDiffToolbar
        files={files}
        fileTotal={fileTotal}
        fileTreeCollapsed={fileTreeCollapsed}
        allSectionsCollapsed={allSectionsCollapsed}
        sideBySide={sideBySide}
        onShowFileTree={() => setFileTreeCollapsed(false)}
        onToggleAllCollapsed={() => setAllSectionsCollapsed(!allSectionsCollapsed)}
        onToggleSideBySide={() =>
          void appStoreActions.updateSettings({
            diffDefaultView: sideBySide ? 'inline' : 'side-by-side'
          })
        }
      />
      <PRFilesListingNotice
        listed={files.length}
        total={fileTotal}
        prUrl={prUrl}
        className="px-3"
      />
      <div className="flex min-h-0 flex-1">
        <CombinedDiffFileTree
          mode="commit"
          worktreePath={repoPath}
          entries={entries}
          sectionIndexByKey={sectionIndexByKey}
          activeSectionKey={activeTreeSectionKey}
          viewedSectionKeys={viewedSectionKeys}
          collapsed={fileTreeCollapsed}
          onCollapsedChange={setFileTreeCollapsed}
          onNavigate={handleTreeNavigate}
        />
        <div
          {...combinedDiffViewportAttributes}
          ref={scrollContainerRef}
          className="min-w-0 flex-1 overflow-auto scrollbar-editor"
        >
          <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const section = sections[virtualItem.index]
              if (!section) {
                return null
              }
              return (
                <div
                  key={virtualItem.key}
                  {...combinedDiffRowAttributes}
                  data-index={virtualItem.index}
                  ref={virtualizer.measureElement}
                  className="absolute left-0 top-0 w-full"
                  style={{ top: `${virtualItem.start}px` }}
                >
                  <DiffSectionItem
                    section={section}
                    index={virtualItem.index}
                    isBranchMode={false}
                    sideBySide={sideBySide}
                    isDark={isDark}
                    sectionHeight={sectionHeights[virtualItem.index]}
                    worktreeId={`github-pr:${repoId}:${prNumber}`}
                    inlineComments={inlineReviewComments}
                    loadSection={loadSection}
                    retrySection={retrySection}
                    toggleSection={toggleSection}
                    openSection={openFilesOnGitHub}
                    openSectionTitle={t(
                      'auto.components.GitHubItemDialog.85a2b66f54',
                      'Open files on GitHub'
                    )}
                    renderHeaderTrailingContent={renderViewedCheckbox}
                    imageUploadAddress={imageUploadAddress}
                    draftScope={draftScope}
                    onAddLineComment={handleAddLineComment}
                    addLineCommentLabel={t(
                      'auto.components.GitHubItemDialog.bf43425540',
                      'Comment'
                    )}
                    addLineCommentPlaceholder={t(
                      'auto.components.GitHubItemDialog.86d84a17ca',
                      'Add a review comment'
                    )}
                    getCommentableLineNumbers={getCommentableLineNumbers}
                    setSectionHeights={setSectionHeights}
                    setSections={setSections}
                    modifiedEditorsRef={modifiedEditorsRef}
                    handleSectionSaveRef={handleSectionSaveRef}
                  />
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
