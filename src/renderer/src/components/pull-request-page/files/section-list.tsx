import React from 'react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import type { editor as monacoEditor } from 'monaco-editor'
import {
  combinedDiffRowAttributes,
  combinedDiffViewportAttributes
} from '@/components/editor/combined-diff/scroll-viewport/combined-diff-viewport'
import { DiffSectionItem } from '@/components/editor/diff/sections/DiffSectionItem'
import type { DiffSectionItemProps } from '@/components/editor/diff/sections/diff-section-item-props'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import { useTranslate } from '@/i18n/use-translate'

type PRFilesCombinedDiffSectionListProps = {
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  virtualItems: VirtualItem[]
  totalSize: number
  measureElement: Virtualizer<HTMLDivElement, Element>['measureElement']
  sections: DiffSection[]
  sectionHeights: Record<number, number>
  sideBySide: boolean
  isDark: boolean
  repoId: string
  prNumber: number
  inlineReviewComments: DiffSectionItemProps['inlineComments']
  loadSection: (index: number) => void
  retrySection: (index: number) => void
  toggleSection: (index: number) => void
  openFileOnGitHub: (index: number) => void
  renderViewedCheckbox: DiffSectionItemProps['renderHeaderTrailingContent']
  imageUploadAddress: DiffSectionItemProps['imageUploadAddress']
  handleAddLineComment: DiffSectionItemProps['onAddLineComment']
  getCommentableLineNumbers: DiffSectionItemProps['getCommentableLineNumbers']
  setSectionHeights: React.Dispatch<React.SetStateAction<Record<number, number>>>
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
  modifiedEditorsRef: React.RefObject<Map<number, monacoEditor.IStandaloneCodeEditor>>
  handleSectionSaveRef: DiffSectionItemProps['handleSectionSaveRef']
}

export function PRFilesCombinedDiffSectionList({
  scrollContainerRef,
  virtualItems,
  totalSize,
  measureElement,
  sections,
  sectionHeights,
  sideBySide,
  isDark,
  repoId,
  prNumber,
  inlineReviewComments,
  loadSection,
  retrySection,
  toggleSection,
  openFileOnGitHub,
  renderViewedCheckbox,
  imageUploadAddress,
  handleAddLineComment,
  getCommentableLineNumbers,
  setSectionHeights,
  setSections,
  modifiedEditorsRef,
  handleSectionSaveRef
}: PRFilesCombinedDiffSectionListProps): React.JSX.Element {
  const t = useTranslate()
  const openSectionTitle = t(
    'auto.components.PullRequestPage.openFileOnGitHub',
    'Open file on GitHub'
  )
  const addLineCommentLabel = t('auto.components.GitHubItemDialog.bf43425540', 'Comment')
  const addLineCommentPlaceholder = t(
    'auto.components.GitHubItemDialog.86d84a17ca',
    'Add a review comment'
  )

  return (
    <div
      {...combinedDiffViewportAttributes}
      ref={scrollContainerRef}
      className="min-w-0 flex-1 overflow-auto scrollbar-editor"
    >
      <div className="relative w-full" style={{ height: `${totalSize}px` }}>
        {virtualItems.map((virtualItem) => {
          const section = sections[virtualItem.index]
          if (!section) {
            return null
          }
          return (
            <div
              key={virtualItem.key}
              {...combinedDiffRowAttributes}
              data-index={virtualItem.index}
              ref={measureElement}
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
                openSection={openFileOnGitHub}
                openSectionTitle={openSectionTitle}
                renderHeaderTrailingContent={renderViewedCheckbox}
                imageUploadAddress={imageUploadAddress}
                onAddLineComment={handleAddLineComment}
                addLineCommentLabel={addLineCommentLabel}
                addLineCommentPlaceholder={addLineCommentPlaceholder}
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
  )
}
