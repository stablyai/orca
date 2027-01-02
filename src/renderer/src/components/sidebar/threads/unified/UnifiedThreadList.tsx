import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import { VirtualizedList } from '@/components/ui/virtualized-list'
import { cn } from '@/lib/class-names'
import { openHeaderCreateComposer } from '@/lib/workspace/creation/header-create-workspace-target'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useShallow } from '@/store/shallow'
import {
  useAppStoreFields,
  useAppStoreFieldsWhen,
  useAppStoreKey
} from '@/store/use-app-store-keys'
import {
  AppStateViewContext,
  createPausedAppStateView,
  type AppStateView
} from '@/store/retained-views/app-state-view'
import { selectWorkspaceListLive } from '@/components/app-rail/app-rail-layout'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { unifiedSidebarView, type UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import {
  handleOpenRepoSettings,
  handleOpenWorktreeVisibility,
  handleRemoveProject
} from '../../worktree-list/rows/project-header-commands'
import { ProjectsCollapseAllButton } from '../../worktree-list/controls/ProjectsCollapseAllButton'
import { getWorktreeCardSurfaceInset } from '../../worktree-list/rows/indentation'
import { PendingWorktreeRow } from '../../worktree-list/rows/PendingWorktreeRow'
import { SidebarWorktreeListDialogs } from '../../worktree-list/rows/ProjectGroupDialogs'
import { useProjectGroupDialogs } from '../../worktree-list/rows/use-project-group-dialogs'
import { useRepoHeaderProjectActions } from '../../worktree-list/viewport/use-repo-header-project-actions'
import { LoadingMarker } from '../../SidebarLoadingStatus'
import { useThreadsStartupPending } from '../use-threads-startup-pending'
import { finishCustomSnooze } from '../snooze/custom-snooze-request'
import { CustomSnoozeDialogHost } from '../snooze/CustomSnoozeDialog'
import { useAdvanceAfterSnooze } from '../snooze/use-advance-after-snooze'
import { ThreadListMotion } from './ThreadListMotion'
import { ThreadListProjectDrag, ThreadListProjectDropIndicator } from './ThreadListProjectDrag'
import { selectWslBridgeOfflineHeaderRepo } from '@/components/wsl-move/distro-offline/wsl-bridge-offline'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { isSameRepoRow } from '@/store/repos/repo-host-identity'
import type { ThreadWslMark } from './ThreadWslMarks'
import { useStoppedWslRepos } from './use-stopped-wsl-repos'
import { UnifiedThreadGroupHeader } from './UnifiedThreadGroupHeader'
import { UnifiedThreadRow } from './UnifiedThreadRow'
import {
  ThreadListEmptyLine,
  ThreadListMoreLine,
  ThreadListWorkspaceRow
} from './UnifiedThreadListLines'
import {
  isUnderAnotherCopy,
  splitSectionRows,
  workspaceRowKey,
  type ThreadListHeader,
  type ThreadListRow
} from './unified-thread-rows'
import { useUnifiedThreadActions, type UnifiedThreadActions } from './unified-threads-store'
import { threadTitleWraps, useListedThreads } from './use-listed-threads'
import { useThreadListCollapse } from './use-thread-list-collapse'
import { useThreadListReveal } from './use-thread-list-reveal'
import { useThreadListRows } from './use-thread-list-rows'
import { useThreadFocus, useThreadListShortcuts } from './use-thread-list-shortcuts'
import { useReportThreadsWorthGrouping } from '../status-tip/threads-worth-grouping'
import { useThreadsViewTelemetry } from './use-threads-view-telemetry'
import { useVisibleThreadReviews } from './use-visible-thread-reviews'

const HEADING_HEIGHT_PX = 30
const LINE_HEIGHT_PX = {
  gap: 8,
  more: 28,
  pending: 38,
  header: HEADING_HEIGHT_PX,
  workspace: HEADING_HEIGHT_PX
}
const SCROLLER_CLASS_NAME =
  'worktree-sidebar-scrollbar min-h-0 overflow-x-hidden overflow-y-auto pl-1'
const rowKey = (row: ThreadListRow) => row.key
const noInboxActions = new Map<string, never>()
const nothing = () => {}

export default function UnifiedThreadList({
  visible = true,
  collapseTarget,
  onRevealReady
}: {
  /** Where the section's heading takes the collapse-all button. */
  collapseTarget?: HTMLElement | null
  visible?: boolean
  onRevealReady?: () => void
}): React.JSX.Element | null {
  const [paused] = useState(createPausedAppStateView)
  // Keep scroll and dialogs mounted. A reveal must still be able to unfold Projects.
  const revealing = useAppStoreFieldsWhen(
    !visible,
    ['pendingRevealWorktree', 'pendingRevealSidebarRow'],
    (state) => Boolean(state.pendingRevealWorktree || state.pendingRevealSidebarRow),
    false
  )
  const listOpen = useAppStoreFields(
    ['activeView', 'appRailIntroStage', 'settings', 'sidebarOpen'],
    selectWorkspaceListLive
  )
  const actions = useUnifiedThreadActions()
  const view = useAppStoreKey('settings', useShallow(unifiedSidebarView))
  const drawn = visible || revealing
  const startupPending = useThreadsStartupPending()
  const ready = actions && view
  return (
    <>
      <LoadingMarker active={visible && (startupPending || !ready)} />
      {ready ? (
        // Folded, the list still answers "Reveal current" and the number keys, so only its rows pause.
        <AppStateViewContext.Provider value={drawn || listOpen ? null : paused}>
          <Threads
            actions={actions}
            visible={visible}
            rowsView={drawn ? null : paused}
            view={view}
            collapseTarget={collapseTarget}
            onRevealReady={onRevealReady}
          />
        </AppStateViewContext.Provider>
      ) : null}
    </>
  )
}

/** Hidden rows keep their last drawing. */
const DrawnRows = memo(
  function DrawnRows({ view, children }: { view: AppStateView | null; children: ReactNode }) {
    return <AppStateViewContext.Provider value={view}>{children}</AppStateViewContext.Provider>
  },
  (previous, next) => next.view !== null && previous.view === next.view
)

const rowHeightEstimate =
  ({ projectName, workspaceName, threadGroupBy }: UnifiedSidebarView) =>
  (row: ThreadListRow): number => {
    if (row.kind !== 'thread') {
      return LINE_HEIGHT_PX[row.kind]
    }
    const { worktree, repo } = row.thread
    const above = projectName && (threadGroupBy !== 'repo' || row.archived || row.snoozed)
    const below =
      (workspaceName && !isThreadHomeWorktree(worktree)) ||
      getWorktreeExecutionHostId(worktree, repo ?? undefined) !== LOCAL_EXECUTION_HOST_ID
    // With no place under the title, the marks move up beside it.
    const marksBesideTitle = above && !below
    const height = marksBesideTitle ? 64 : above ? 84 : 60
    return height + (threadTitleWraps(row.thread, above && !marksBesideTitle) ? 20 : 0)
  }

// oxlint-disable-next-line max-lines-per-function -- one virtualized list whose rows, reveal and shortcuts share an order.
function Threads({
  visible,
  rowsView,
  actions,
  view,
  collapseTarget,
  onRevealReady
}: ComponentProps<typeof UnifiedThreadList> & {
  rowsView: AppStateView | null
  actions: UnifiedThreadActions
  view: UnifiedSidebarView
}): React.JSX.Element {
  const profile = useAppStoreKey('activeOrcaProfileId')
  useLayoutEffect(() => () => finishCustomSnooze(null), [profile])
  const byProject = view.threadGroupBy === 'repo'
  const estimateRowHeightPx = useMemo(() => rowHeightEstimate(view), [view])
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  useThreadsViewTelemetry(visible && !view.workspaces ? scroller : null)
  const [snoozedScroller, setSnoozedScroller] = useState<HTMLDivElement | null>(null)
  const [doneScroller, setDoneScroller] = useState<HTMLDivElement | null>(null)
  const list = useListedThreads(view.threadGroupBy, view.projectName)
  useReportThreadsWorthGrouping(visible === true && !view.workspaces, list.openThreadCount)
  const { repos, projectGroups, repoMap, repoOf, namesHomeHosts, currentWorkspace, offlinePlaces } =
    list
  const { rows, build, folded, frontKey, toggleMore } = useThreadListRows(list, view)
  const { listed, sections } = useMemo(() => {
    const { listed, snoozed, done } = splitSectionRows(rows)
    const section = ([heading, ...threads]: ThreadListRow[], all: ThreadListRow[]) =>
      heading && { heading, threads, rows: all }
    return { listed, sections: { snoozed: section(snoozed, snoozed), done: section(done, done) } }
  }, [rows])
  const settings = useAppStoreKey(
    'settings',
    useShallow((value) => ({
      worktreeVisibilityDefaults: value?.worktreeVisibilityDefaults
    }))
  )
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
      new Set(listed.flatMap((row) => (row.kind === 'header' && row.depth === 0 ? [row.key] : []))),
    [listed]
  )
  const collapse = useThreadListCollapse(rows, build)
  const { revealedKey, mountedKey } = useThreadListReveal({
    visibleRows: rows,
    build,
    groupBy: view.threadGroupBy,
    folded,
    frontKey,
    scroller,
    snoozedScroller,
    doneScroller,
    list
  })
  // Only a list that is listening may take a reveal asked for before it loaded.
  useEffect(() => onRevealReady?.(), [onRevealReady])
  // The start page or a workspace being created takes the mark from the row behind it.
  const startCoversWorkspace = useAppStoreFields(
    ['activeView', 'activePendingCreationId', 'pendingWorktreeCreations', 'startPages'],
    selectWorktreeCreationSurfaceShown
  )
  const marksCurrent =
    useAppStoreKey('activeView', (activeView) => activeView === 'terminal') && !startCoversWorkspace
  const steppable = useMemo(
    () =>
      rows.flatMap((row) =>
        row.kind === 'thread' && !row.archived && !row.snoozed && !row.thread.saved
          ? [row.thread]
          : []
      ),
    [rows]
  )
  useThreadListShortcuts({
    scroller,
    threads: steppable,
    selectedKey: frontKey,
    open: actions.open
  })
  const rowActions = useThreadFocus(
    rows,
    useAdvanceAfterSnooze(actions, steppable, marksCurrent ? frontKey : undefined)
  )
  // Lanes need each review's state even when the rows do not show it.
  const byReview = view.threadGroupBy === 'pr-status'
  useVisibleThreadReviews(
    scroller,
    snoozedScroller,
    doneScroller,
    visible && (view.reviews || byReview) ? rows : null
  )
  const stoppedRepos = useStoppedWslRepos(repos)
  // Only WSL marks ask which heading a row is under.
  const asksHeading = offlinePlaces !== null || stoppedRepos.length > 0
  const headingOf = useMemo(() => {
    if (!asksHeading) {
      return null
    }
    const byRow = new Map<string, ThreadListHeader>()
    let heading: ThreadListHeader | undefined
    for (const row of listed) {
      if (row.kind === 'header') {
        heading = row
      } else if (heading) {
        byRow.set(row.key, heading)
      }
    }
    return byRow
  }, [asksHeading, listed])
  /** Offline, with no project heading above that says so. */
  const marksOffline = (
    key: string,
    worktree: Worktree,
    repo: Repo | null | undefined,
    apart = false
  ) => {
    const place = offlinePlaces?.of(worktree, repo)
    return (
      place === 'row' ||
      (place === 'heading' &&
        (apart || !byProject || isUnderAnotherCopy(headingOf?.get(key), worktree)))
    )
  }
  const wslMarkOf = (...row: Parameters<typeof marksOffline>): ThreadWslMark | null => {
    if (marksOffline(...row)) {
      return 'offline'
    }
    const [key, worktree, repo, apart] = row
    const stopped = repo && stoppedRepos.find((stopped) => isSameRepoRow(stopped, repo))
    // Offline outranks stopped: starting the distro would bring nothing back.
    if (!stopped || offlinePlaces?.of(worktree, repo)) {
      return null
    }
    const heading = headingOf?.get(key)?.repo
    return apart || !byProject || (heading && !isSameRepoRow(heading, stopped)) ? 'stopped' : null
  }
  const headingOffline = ({ repo, projectGroup }: ThreadListHeader): boolean => {
    if (!offlinePlaces) {
      return false
    }
    return repo
      ? offlinePlaces.heading(selectWslBridgeOfflineHeaderRepo(repos, repo, undefined))
      : !!projectGroup && offlinePlaces.heading({ ...projectGroup, path: projectGroup.parentPath })
  }
  const renderLine = (row: Exclude<ThreadListRow, ThreadListHeader>): React.ReactNode => {
    switch (row.kind) {
      case 'gap':
        return <div className="h-2" />
      case 'more':
        return <ThreadListMoreLine row={row} onToggle={() => toggleMore(row.key)} />
      case 'pending':
        return (
          <div className={cn('pb-1', view.threadGroupBy !== 'none' && 'pl-2.5')}>
            <PendingWorktreeRow
              layout="threads"
              creationId={row.creationId}
              repoName={repoMap.get(row.repoId)?.displayName ?? null}
            />
          </div>
        )
      case 'workspace':
        return (
          <ThreadListWorkspaceRow
            worktree={row.worktree}
            repo={repoOf(row.worktree)}
            namesHomeHosts={namesHomeHosts}
            selected={marksCurrent && row.worktree === currentWorkspace}
            revealed={row.key === revealedKey}
            wslMark={wslMarkOf(row.key, row.worktree, repoOf(row.worktree))}
            ungrouped={!byProject}
          />
        )
      case 'thread':
        return (
          <UnifiedThreadRow
            thread={row.thread}
            archived={row.archived}
            snoozed={row.snoozed}
            namesHomeHosts={namesHomeHosts}
            actions={rowActions}
            selected={row.key === frontKey && marksCurrent}
            revealed={row.key === revealedKey}
            wslMark={wslMarkOf(
              row.key,
              row.thread.worktree,
              row.thread.repo,
              row.archived || row.snoozed
            )}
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
        offline={headingOffline(row)}
        projectGroups={projectGroups}
        projectActions={projectActions}
        groupDialogs={groupDialogs}
        onToggleAll={collapse.toggle}
      />
    ) : (
      <div
        key={row.key}
        data-thread-list-row={row.key}
        data-thread-workspace-identity={
          row.kind === 'thread'
            ? getWorktreeHostIdentity(row.thread.worktree)
            : row.kind === 'workspace'
              ? getWorktreeHostIdentity(row.worktree)
              : undefined
        }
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
  const renderRows = (
    shown: readonly ThreadListRow[],
    scrollElement: HTMLDivElement | null
  ): React.ReactNode => (
    <VirtualizedList
      rows={shown}
      getRowKey={rowKey}
      activeRowKey={
        mountedKey ?? frontKey ?? (currentWorkspace && workspaceRowKey(currentWorkspace))
      }
      revealActiveRowOnKeyChangeOnly
      scrollElement={scrollElement}
      estimateRowHeightPx={estimateRowHeightPx}
      stickyRowKeys={headings}
      stickyRowHeightPx={HEADING_HEIGHT_PX}
      renderRow={renderRow}
    />
  )
  const motionSnoozes = sections.snoozed?.threads.length
    ? list.snoozed.rows()
    : list.snoozed.visible
  const renderSection = (
    section: (typeof sections)['done'] | undefined,
    scrollElement: HTMLDivElement | null,
    ref: (element: HTMLDivElement | null) => void,
    hook: Record<`data-${string}`, string>
  ): React.ReactNode =>
    section ? (
      // Its heading and rows are rows of the grid; focus and tests still find the section.
      <div className="contents" {...hook}>
        <div className="pl-1">{renderRow(section.heading)}</div>
        <div
          ref={ref}
          data-thread-workspaces=""
          className={cn(SCROLLER_CLASS_NAME, section.threads.length > 0 && 'pb-2')}
        >
          <ThreadListMotion
            scroller={scrollElement}
            rows={section.rows}
            active={list.active}
            snoozed={motionSnoozes}
            archived={list.archived}
            groupBy={view.threadGroupBy}
            frontKey={frontKey}
          >
            {renderRows(section.threads, scrollElement)}
          </ThreadListMotion>
        </div>
      </div>
    ) : null
  return (
    <>
      <CustomSnoozeDialogHost />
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
      <DrawnRows view={rowsView}>
        <ThreadListProjectDrag
          rows={listed}
          scroller={scroller}
          groupBy={view.threadGroupBy}
          list={list}
        >
          <div
            ref={setScroller}
            data-unified-thread-list=""
            data-thread-workspaces=""
            // A row focused by key stops under the pinned heading.
            className={cn(SCROLLER_CLASS_NAME, 'flex-1 scroll-pt-7.5 pb-2')}
          >
            <ThreadListProjectDropIndicator />
            <ThreadListMotion
              scroller={scroller}
              rows={listed}
              active={list.active}
              snoozed={motionSnoozes}
              archived={list.archived}
              groupBy={view.threadGroupBy}
              frontKey={frontKey}
            >
              {rows.length === 0 ? <ThreadListEmptyLine /> : null}
              {renderRows(listed, scroller)}
            </ThreadListMotion>
          </div>
        </ThreadListProjectDrag>
        {sections.snoozed || sections.done ? (
          // Each open section gets its share of the height, and what one leaves goes to the other.
          <div className="grid max-h-1/2 shrink-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,auto)_auto_minmax(0,auto)] border-t border-worktree-sidebar-section-divider pt-1">
            {renderSection(sections.snoozed, snoozedScroller, setSnoozedScroller, {
              'data-thread-list-snoozed': ''
            })}
            {renderSection(sections.done, doneScroller, setDoneScroller, {
              'data-thread-list-done': ''
            })}
          </div>
        ) : null}
      </DrawnRows>
    </>
  )
}
