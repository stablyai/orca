import { useEffect, useMemo, useState, type ComponentProps } from 'react'
import { createPortal } from 'react-dom'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { useTranslate } from '@/i18n/use-translate'
import { openHeaderCreateComposer } from '@/lib/workspace/creation/header-create-workspace-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { unifiedSidebarView, type UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import {
  handleOpenRepoSettings,
  handleOpenWorktreeVisibility,
  handleRemoveProject
} from '../../worktree-list/rows/project-header-commands'
import { ProjectsCollapseAllButton } from '../../worktree-list/controls/ProjectsCollapseAllButton'
import { getWorktreeCardSurfaceInset } from '../../worktree-list/rows/indentation'
import { SidebarWorktreeListDialogs } from '../../worktree-list/rows/ProjectGroupDialogs'
import { useProjectGroupDialogs } from '../../worktree-list/rows/use-project-group-dialogs'
import { useRepoHeaderProjectActions } from '../../worktree-list/viewport/use-repo-header-project-actions'
import { SidebarLoadingStatus } from '../../SidebarLoadingStatus'
import { useStartPageFocused } from '../../use-start-page-focused'
import { ThreadListMotion } from './ThreadListMotion'
import { UnifiedThreadGroupHeader } from './UnifiedThreadGroupHeader'
import { UnifiedThreadRow } from './UnifiedThreadRow'
import { ThreadListMoreLine, ThreadListWorkspaceRow } from './UnifiedThreadListLines'
import { workspaceRowKey, type ThreadListHeader, type ThreadListRow } from './unified-thread-rows'
import { useUnifiedThreads, type UnifiedThreadActions } from './unified-threads-store'
import { useListedThreads } from './use-listed-threads'
import { useThreadListCollapse } from './use-thread-list-collapse'
import { useThreadListReveal } from './use-thread-list-reveal'
import { useThreadListRows } from './use-thread-list-rows'
import { useThreadListShortcuts } from './use-thread-list-shortcuts'
import { useVisibleThreadReviews } from './use-visible-thread-reviews'

const HEADING_HEIGHT_PX = 30
const rowKey = (row: ThreadListRow) => row.key
const noInboxActions = new Map<string, never>()
const nothing = () => {}

export default function UnifiedThreadList({
  collapseTarget,
  onRevealReady
}: {
  /** Where the section's heading takes the collapse-all button. */
  collapseTarget?: HTMLElement | null
  onRevealReady?: () => void
}): React.JSX.Element | null {
  const actions = useUnifiedThreads((state) => state.actions)
  const settings = useAppStoreKey('settings')
  const view = unifiedSidebarView(settings)
  return actions && view ? (
    <Threads
      actions={actions}
      view={view}
      collapseTarget={collapseTarget}
      onRevealReady={onRevealReady}
    />
  ) : (
    <SidebarLoadingStatus section="workspaces" />
  )
}

// The longest titles that fit one line of a sidebar at its default width, alone and beside the row's state.
const ONE_LINE_TITLE_LENGTH = 31
const ONE_LINE_TITLE_BESIDE_STATE_LENGTH = 27

const compactRowHeightPx = ({ kind }: ThreadListRow): number =>
  kind === 'gap' ? 8 : kind === 'more' ? 28 : HEADING_HEIGHT_PX
const detailedRowHeightPx = (
  row: ThreadListRow,
  projectLine: 'all' | 'archived' | 'none'
): number => {
  if (row.kind !== 'thread') {
    return compactRowHeightPx(row)
  }
  const [oneLine, titleLength] =
    projectLine === 'all' || (projectLine === 'archived' && row.archived)
      ? [84, ONE_LINE_TITLE_LENGTH]
      : [60, ONE_LINE_TITLE_BESIDE_STATE_LENGTH]
  return row.thread.paneTitle.length > titleLength ? oneLine + 20 : oneLine
}
const flatRowHeightPx = (row: ThreadListRow): number => detailedRowHeightPx(row, 'all')
const groupedRowHeightPx = (row: ThreadListRow): number => detailedRowHeightPx(row, 'archived')
const unnamedRowHeightPx = (row: ThreadListRow): number => detailedRowHeightPx(row, 'none')

function Threads({
  actions,
  view,
  collapseTarget,
  onRevealReady
}: ComponentProps<typeof UnifiedThreadList> & {
  actions: UnifiedThreadActions
  view: UnifiedSidebarView
}): React.JSX.Element {
  const t = useTranslate()
  const detailed = view.threadRows === 'detailed'
  const byProject = view.threadGroupBy === 'repo'
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const list = useListedThreads()
  const { repoMap, repoOf, namesHomeHosts, currentWorkspace } = list
  const { rows, build, folded, frontKey, toggleMore } = useThreadListRows(list, view)
  const settings = useAppStoreKey('settings')
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const groupDialogs = useProjectGroupDialogs({ repos, repoMap, projectGroups })
  const projectActions = useRepoHeaderProjectActions(
    {
      handleOpenRepoSettings,
      handleOpenWorktreeVisibility,
      handleCreateGroupFromRepo: groupDialogs.handleCreateGroupFromRepo,
      handleMoveProjectToGroup: groupDialogs.handleMoveProjectToGroup,
      handleRemoveProjectFromGroup: groupDialogs.handleRemoveProjectFromGroup,
      handleRemoveProject,
      handleCreateForRepo: openHeaderCreateComposer
    },
    settings
  )
  const headings = useMemo(
    () =>
      new Set(rows.flatMap((row) => (row.kind === 'header' && row.depth === 0 ? [row.key] : []))),
    [rows]
  )
  const collapse = useThreadListCollapse(rows, build)
  const { revealedKey, mountedKey } = useThreadListReveal({
    build,
    folded,
    frontKey,
    scroller,
    list
  })
  // Only a list that is listening may take a reveal asked for before it loaded.
  useEffect(() => onRevealReady?.(), [onRevealReady])
  // The start page takes the mark from the row behind it without moving the list.
  const startPageFocused = useStartPageFocused()
  const marksCurrent =
    useAppStoreKey('activeView', (activeView) => activeView === 'terminal') && !startPageFocused
  const steppable = useMemo(
    () =>
      rows.flatMap((row) =>
        row.kind === 'thread' && !row.archived && !row.thread.saved ? [row.thread] : []
      ),
    [rows]
  )
  useThreadListShortcuts({
    scroller,
    threads: steppable,
    selectedKey: frontKey,
    open: actions.open
  })
  // Lanes need each review's state even when the rows do not show it.
  const byReview = view.threadGroupBy === 'pr-status'
  useVisibleThreadReviews(scroller, view.reviews || byReview ? rows : null)
  const renderLine = (row: Exclude<ThreadListRow, ThreadListHeader>): React.ReactNode => {
    switch (row.kind) {
      case 'gap':
        return <div className="h-2" />
      case 'more':
        return (
          <ThreadListMoreLine row={row} detailed={detailed} onToggle={() => toggleMore(row.key)} />
        )
      case 'workspace':
        return (
          <ThreadListWorkspaceRow
            worktree={row.worktree}
            repo={repoOf(row.worktree)}
            namesHomeHosts={namesHomeHosts}
            selected={marksCurrent}
            revealed={row.key === revealedKey}
            ungrouped={!byProject}
          />
        )
      case 'thread':
        return (
          <UnifiedThreadRow
            thread={row.thread}
            archived={row.archived}
            namesHomeHosts={namesHomeHosts}
            actions={actions}
            selected={row.key === frontKey && marksCurrent}
            revealed={row.key === revealedKey}
            view={view}
          />
        )
    }
  }
  const renderRow = (row: ThreadListRow): React.ReactNode =>
    row.kind === 'header' ? (
      <UnifiedThreadGroupHeader
        key={row.key}
        row={row}
        projectGroups={projectGroups}
        projectActions={projectActions}
        groupDialogs={groupDialogs}
        onToggleAll={collapse.toggle}
      />
    ) : (
      <div
        key={row.key}
        data-thread-list-row={row.key}
        data-review-worktree={
          byReview && row.kind === 'thread' ? row.thread.worktree.id : undefined
        }
        style={{
          paddingLeft: getWorktreeCardSurfaceInset({ isGrouped: true, groupDepth: row.depth })
        }}
      >
        {renderLine(row)}
      </div>
    )
  return (
    <>
      {collapseTarget && collapse.toggle
        ? createPortal(
            <ProjectsCollapseAllButton
              allCollapsed={collapse.allCollapsed}
              onToggle={collapse.toggle}
            />,
            collapseTarget
          )
        : null}
      <SidebarWorktreeListDialogs
        dialogs={groupDialogs}
        repos={repos}
        suppressExternalWorktreeInboxRepoKey={null}
        setSuppressExternalWorktreeInboxRepoKey={nothing}
        newExternalWorktreeInboxActionState={noInboxActions}
        onConfirmSuppressExternalWorktreeInbox={nothing}
        onOpenWorktreeVisibility={handleOpenWorktreeVisibility}
      />
      <div
        ref={setScroller}
        data-unified-thread-list=""
        // A row focused by key stops under the pinned heading.
        className="worktree-sidebar-scrollbar min-h-0 flex-1 scroll-pt-7.5 overflow-x-hidden overflow-y-auto pb-2 pl-1 data-moving:pointer-events-none data-moving:[&_[data-activity-thread-control]]:pointer-events-none!"
      >
        <ThreadListMotion
          scroller={scroller}
          rows={rows}
          active={list.active}
          archived={list.archived}
        >
          {rows.length === 0 ? (
            <p className="px-4 py-6 text-center text-[11px] text-muted-foreground">
              {t('threads.none', 'No threads yet. Start an agent in a workspace to see it here.')}
            </p>
          ) : null}
          <VirtualizedList
            rows={rows}
            getRowKey={rowKey}
            activeRowKey={
              mountedKey ?? frontKey ?? (currentWorkspace && workspaceRowKey(currentWorkspace))
            }
            revealActiveRowOnKeyChangeOnly
            scrollElement={scroller}
            estimateRowHeightPx={
              !detailed
                ? compactRowHeightPx
                : !view.projectName
                  ? unnamedRowHeightPx
                  : byProject
                    ? groupedRowHeightPx
                    : flatRowHeightPx
            }
            stickyRowKeys={headings}
            stickyRowHeightPx={HEADING_HEIGHT_PX}
            renderRow={renderRow}
          />
        </ThreadListMotion>
      </div>
    </>
  )
}
