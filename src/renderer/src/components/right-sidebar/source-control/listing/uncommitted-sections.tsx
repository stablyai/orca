import React from 'react'
import { Minus, Plus, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { ConflictResolution } from '../../../../../../shared/source-control/listing/source-control-entry-actions'
import type { SourceControlViewMode } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import {
  getDiscardAllPaths,
  getUnstageAllPaths,
  isStageableStatusEntry,
  type DiscardAllArea
} from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import { ActionButton } from './action-button'
import { SectionHeader } from './section-header'
import { SourceControlSectionFileList } from './section-file-list'
import { useIsSourceControlCard } from '../panel/worktree-scope'
import {
  getSourceControlSectionViewAction,
  type SourceControlDisplaySection,
  type SourceControlDisplaySectionId,
  type SourceControlDisplaySectionArea,
  type SourceControlSectionViewAction
} from '../../../../../../shared/source-control/listing/source-control-section-order'
import type {
  RenderableSourceControlNode,
  RenderableSubmoduleListItem
} from './submodule-expansion'
import type { SourceControlRowOpenEvent } from './split-open'
import type { SourceControlProjectedSection } from './use-file-projection'

const SECTION_LABELS: Record<SourceControlDisplaySectionArea, { key: string; fallback: string }> = {
  staged: {
    key: 'auto.components.right.sidebar.SourceControl.48a003c1b1',
    fallback: 'Staged'
  },
  unstaged: {
    key: 'auto.components.right.sidebar.SourceControl.d4ef4bafc5',
    fallback: 'Changes'
  }
}
const CONFLICTS_SECTION_LABEL = {
  key: 'auto.components.right.sidebar.SourceControl.conflictsSection',
  fallback: 'Conflicts'
}

export function SourceControlUncommittedSections(props: {
  displaySections: SourceControlProjectedSection[]
  unfilteredDisplaySectionsById: ReadonlyMap<
    SourceControlDisplaySectionId,
    SourceControlDisplaySection
  >
  normalizedFilter: string
  collapsedSections: Set<string>
  toggleSection: (id: string) => void
  onViewSection: (action: SourceControlSectionViewAction) => void
  isExecutingBulk: boolean
  requestDiscardAllInArea: (area: DiscardAllArea, paths?: readonly string[]) => void
  handleStageAllPaths: (paths: readonly string[]) => Promise<void>
  /** Stages a section header's set; a capped listing defers "all" to the host. */
  handleStageSectionPaths: (
    sectionId: SourceControlDisplaySectionId,
    paths: readonly string[]
  ) => Promise<void>
  handleUnstagePaths: (paths: readonly string[]) => Promise<void>
  sourceControlViewMode: SourceControlViewMode
  visibleTreeRowsBySection: Partial<
    Record<SourceControlDisplaySectionId, RenderableSourceControlNode[]>
  >
  visibleListRowsBySection: Partial<
    Record<SourceControlDisplaySectionId, RenderableSubmoduleListItem[]>
  >
  fileListScrollElement: HTMLDivElement | null
  collapsedTreeDirs: Set<string>
  toggleTreeDir: (key: string) => void
  requestDiscardPaths: (area: DiscardAllArea, paths: readonly string[]) => void
  expandedSubmoduleKeys: Set<string>
  toggleSubmodule: (entry: Pick<GitStatusEntry, 'area' | 'path'>) => void
  currentWorktreeId: string
  worktreePath: string
  selectedKeySet: ReadonlySet<string>
  activeOpenRowKeys: ReadonlySet<string>
  handleSelect: (event: React.MouseEvent, key: string, entry: GitStatusEntry) => void
  handleContextMenu: (key: string) => void
  revealInExplorer: (worktreeId: string, absolutePath: string) => void
  activeConnectionId: string | null
  handleOpenDiff: (entry: GitStatusEntry, event?: SourceControlRowOpenEvent) => void
  handleStage: (path: string) => Promise<void>
  handleResolveConflict: (entry: GitStatusEntry, resolution: ConflictResolution) => Promise<void>
  handleUnstage: (path: string, oldPath?: string) => Promise<void>
  requestDiscardEntry: (entry: GitStatusEntry) => void
  getDiffCommentCount: (path: string) => number
  workingTreeAbsentPaths: ReadonlySet<string>
}): React.JSX.Element {
  const embedded = useIsSourceControlCard()
  const t = useTranslate()
  return (
    <>
      {props.displaySections.map((section) => {
        const { area, id, items } = section
        const isCollapsed = props.collapsedSections.has(id)
        // Bulk actions use unfiltered groups; hide them while filtering and share execution eligibility to avoid empty actions.
        const actionSection = props.unfilteredDisplaySectionsById.get(id) ?? section
        const actionItems = actionSection.items
        const stageAllPaths = actionItems.filter(isStageableStatusEntry).map((entry) => entry.path)
        const unstageAllPaths = getUnstageAllPaths(actionItems)
        const discardAllPaths = getDiscardAllPaths(actionItems, area)
        const canStageAll = !props.normalizedFilter && stageAllPaths.length > 0
        const canUnstageAll = !props.normalizedFilter && unstageAllPaths.length > 0
        const canRevertAll = !props.normalizedFilter && discardAllPaths.length > 0
        const sectionLabel = id === 'conflicts' ? CONFLICTS_SECTION_LABEL : SECTION_LABELS[area]
        const sectionViewAction = getSourceControlSectionViewAction(actionSection)
        return (
          <div key={id}>
            <SectionHeader
              label={t(sectionLabel.key, sectionLabel.fallback)}
              // Hidden files still count, so a collapsed section never hides what Git will act on.
              count={items.length + section.hiddenTestCount}
              // The Conflicts section's own count already says it; repeating it reads as a duplicate.
              conflictCount={
                id === 'conflicts'
                  ? 0
                  : items.filter((entry) => entry.conflictStatus === 'unresolved').length
              }
              isCollapsed={isCollapsed}
              onToggle={() => props.toggleSection(id)}
              actions={
                <div className="flex items-center">
                  {canRevertAll && (
                    <ActionButton
                      icon={Undo2}
                      title={t(
                        'auto.components.right.sidebar.SourceControl.ce41708855',
                        'Discard all'
                      )}
                      onClick={(event) => {
                        event.stopPropagation()
                        props.requestDiscardAllInArea(area, discardAllPaths)
                      }}
                      disabled={props.isExecutingBulk}
                    />
                  )}
                  {canStageAll && (
                    <ActionButton
                      icon={Plus}
                      title={t(
                        'auto.components.right.sidebar.SourceControl.24d2598eff',
                        'Stage all'
                      )}
                      onClick={(event) => {
                        event.stopPropagation()
                        void props.handleStageSectionPaths(id, stageAllPaths)
                      }}
                      disabled={props.isExecutingBulk}
                    />
                  )}
                  {canUnstageAll && (
                    <ActionButton
                      icon={Minus}
                      title={t(
                        'auto.components.right.sidebar.SourceControl.9339382454',
                        'Unstage all'
                      )}
                      onClick={(event) => {
                        event.stopPropagation()
                        void props.handleUnstagePaths(unstageAllPaths)
                      }}
                      disabled={props.isExecutingBulk}
                    />
                  )}
                  {sectionViewAction ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="px-1.5 text-muted-foreground hover:text-foreground"
                      onClick={(event) => {
                        event.stopPropagation()
                        props.onViewSection(sectionViewAction)
                      }}
                    >
                      {t('auto.components.right.sidebar.SourceControl.48db37cca9', 'View all')}
                    </Button>
                  ) : null}
                </div>
              }
            />
            <Collapse open={!isCollapsed}>
              <div className={embedded ? 'py-px' : undefined}>
                <SourceControlSectionFileList
                  treeRows={props.visibleTreeRowsBySection[id] ?? []}
                  listRows={props.visibleListRowsBySection[id] ?? []}
                  sourceControlViewMode={props.sourceControlViewMode}
                  fileListScrollElement={props.fileListScrollElement}
                  // Directory actions act on visible rows only, so hide them while rows are hidden.
                  hideBulkActions={Boolean(props.normalizedFilter) || section.hiddenTestCount > 0}
                  isExecutingBulk={props.isExecutingBulk}
                  collapsedTreeDirs={props.collapsedTreeDirs}
                  toggleTreeDir={props.toggleTreeDir}
                  requestDiscardPaths={props.requestDiscardPaths}
                  handleStageAllPaths={props.handleStageAllPaths}
                  handleUnstagePaths={props.handleUnstagePaths}
                  expandedSubmoduleKeys={props.expandedSubmoduleKeys}
                  toggleSubmodule={props.toggleSubmodule}
                  currentWorktreeId={props.currentWorktreeId}
                  worktreePath={props.worktreePath}
                  selectedKeySet={props.selectedKeySet}
                  activeOpenRowKeys={props.activeOpenRowKeys}
                  handleSelect={props.handleSelect}
                  handleContextMenu={props.handleContextMenu}
                  revealInExplorer={props.revealInExplorer}
                  activeConnectionId={props.activeConnectionId}
                  handleOpenDiff={props.handleOpenDiff}
                  handleStage={props.handleStage}
                  handleResolveConflict={props.handleResolveConflict}
                  handleUnstage={props.handleUnstage}
                  requestDiscardEntry={props.requestDiscardEntry}
                  getDiffCommentCount={props.getDiffCommentCount}
                  workingTreeAbsentPaths={props.workingTreeAbsentPaths}
                />
              </div>
            </Collapse>
          </div>
        )
      })}
    </>
  )
}
