import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { threadTitleWraps } from './use-listed-threads'
import { memo, useMemo, type ReactNode } from 'react'
import { ChevronDown, Folder, GitBranch, Terminal } from 'lucide-react'
import { branchDisplayName } from '../../workspace-card/identity/worktree-branch-display'
import { sidebarWorkspaceName } from '../../workspace-card/identity/worktree-card-title-display'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { AppStateViewContext, type AppStateView } from '@/store/retained-views/app-state-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { CardHostBadge } from '../../workspace-card/host/CardHostBadge'
import { isSharedThreadHome } from '../../worktree-list/listing/no-project-rows'
import { useThreadsStartupPending } from '../use-threads-startup-pending'
import { TabFace, type TabFaceParts } from './TabFace'
import { ThreadRowFrame } from './ThreadRowFrame'
import { WorkspaceRowHoverCard } from './WorkspaceRowHoverCard'
import { ThreadRowWslMark, type ThreadWslMark } from './ThreadWslMarks'
import type { ThreadListRow } from './unified-thread-rows'
import { useCardTabActions } from './use-card-tab-actions'
import { useArchivedPanes } from './unarchived-agent-rows'
import { useUnifiedThreads } from './unified-threads-store'
import { useIsUnnamedThread, useThreadHomeTabs, withoutSetAside } from './use-thread-home-tabs'
import { useThreadHostName } from './use-thread-host-name'

export const THREAD_LIST_HEADING_HEIGHT_PX = 30
const LINE_HEIGHT_PX = {
  gap: 8,
  more: 28,
  pending: 38,
  header: THREAD_LIST_HEADING_HEIGHT_PX,
  workspace: THREAD_LIST_HEADING_HEIGHT_PX
}

export const threadListRowHeightEstimate =
  ({ projectName, workspaceName, threadGroupBy }: UnifiedSidebarView) =>
  (row: ThreadListRow): number => {
    if (row.kind !== 'thread') {
      return LINE_HEIGHT_PX[row.kind]
    }
    const { worktree, repo } = row.thread
    const above = Boolean(
      projectName && (threadGroupBy !== 'repo' || row.archived || row.snoozed || row.pinned)
    )
    const below =
      (workspaceName && !isThreadHomeWorktree(worktree)) ||
      getWorktreeExecutionHostId(worktree, repo ?? undefined) !== LOCAL_EXECUTION_HOST_ID
    const marksBesideTitle = above && !below
    const waitingExtra =
      !row.archived && !row.snoozed && (row.thread.waitingWorkers?.length ?? 0) > 0 ? 22 : 0
    return (
      (marksBesideTitle ? 64 : above ? 84 : 60) +
      (threadTitleWraps(row.thread, above && !marksBesideTitle) ? 20 : 0) +
      waitingExtra
    )
  }

export function ThreadListEmptyLine(): React.JSX.Element | null {
  const t = useTranslate()
  return useThreadsStartupPending() ? null : (
    <p className="py-1.5 pr-4 pl-3 text-[11px] text-muted-foreground">
      {t('threads.none', 'No threads yet. Start an agent in a workspace to see it here.')}
    </p>
  )
}

export function ThreadListMoreLine({
  row,
  onToggle
}: {
  row: Extract<ThreadListRow, { kind: 'more' }>
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = row.open ? t('threads.fewer', 'Show fewer') : t('threads.showMore', 'Show more')
  return (
    <button
      type="button"
      data-thread-target=""
      data-worktree-card-v2=""
      aria-expanded={row.open}
      onClick={onToggle}
      className={cn(
        'flex h-7 min-w-0 items-center gap-1 rounded-lg border border-transparent px-2.25 text-left text-xs leading-none text-muted-foreground worktree-sidebar-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring',
        // Its fill and its words start where the rows' above it do.
        'ml-2.5 w-[calc(100%-0.625rem)]'
      )}
    >
      <span className="truncate">{label}</span>
      <ChevronDown
        aria-hidden
        className={cn(
          'size-2.5 shrink-0 transition-transform motion-reduce:transition-none',
          !row.open && '-rotate-90'
        )}
      />
    </button>
  )
}

/** A workspace that has no thread, or its tabs while it has no name to go by. */
export const ThreadListWorkspaceRow = memo(function ThreadListWorkspaceRow({
  worktree,
  repo,
  namesHomeHosts,
  selected,
  revealed,
  wslMark,
  ungrouped
}: {
  worktree: Worktree
  repo: Repo | undefined
  namesHomeHosts: boolean
  selected: boolean
  revealed: boolean
  wslMark: ThreadWslMark | null
  ungrouped: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const project = repo?.displayName
  const host = useThreadHostName(worktree, repo, namesHomeHosts)
  const name = sidebarWorkspaceName(worktree, t).trim() || branchDisplayName(worktree.branch)
  const place = [project, name, host].filter(Boolean).join(' · ')
  const Icon = worktree.branch ? GitBranch : Folder
  const shared = isSharedThreadHome(worktree, t('startPage.noProject', 'No project'))
  const allTabs = useThreadHomeTabs(worktree, true, shared)
  const unnamed = useIsUnnamedThread(worktree) || shared
  const actions = useCardTabActions(worktree.hostId)
  const activeTabId = useAppStoreFields(
    ['activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
    (state) => selectActiveTabForWorktree(state, worktree.id)?.id
  )
  const archived = useArchivedPanes(worktree.id)
  const snoozed = useUnifiedThreads((state) => (shared ? state.snoozedPanes : null))
  // Snoozed and Done already list these.
  const tabs = useMemo(
    () => (snoozed ? withoutSetAside(allTabs, activeTabId, [...archived, ...snoozed]) : allTabs),
    [allTabs, activeTabId, archived, snoozed]
  )
  const frontId = activeTabId ?? tabs[0]?.id
  const line = (
    { icon, title, mark }: TabFaceParts,
    label: string,
    details: string,
    front: boolean,
    onOpen: () => void
  ): React.JSX.Element => (
    <WorkspaceRowHoverCard
      worktree={worktree}
      repo={repo}
      title={details}
      titleFixed={shared && tabs.length > 0}
    >
      <div className="pb-0.5">
        <ThreadRowFrame
          layout="compact"
          label={label}
          selected={selected && front}
          revealed={revealed && front}
          onOpen={onOpen}
          lead={<span className="flex size-3.5 items-center justify-center">{icon}</span>}
        >
          <div className="flex h-6.5 items-center gap-1.5">
            <span
              aria-hidden
              className="min-w-0 flex-1 truncate text-[13px] leading-tight text-foreground"
            >
              {title}
            </span>
            {mark}
            {wslMark ? <ThreadRowWslMark mark={wslMark} worktree={worktree} repo={repo} /> : null}
            {host ? <CardHostBadge card={{ worktree, repo: undefined }} label={host} /> : null}
          </div>
        </ThreadRowFrame>
      </div>
    </WorkspaceRowHoverCard>
  )
  if (unnamed && tabs.length > 0) {
    return (
      <>
        {tabs.map((tab) => (
          <TabFace key={tab.id} tab={tab}>
            {(face) =>
              line(
                face,
                [face.title, host].filter(Boolean).join(' · '),
                face.title,
                tab.id === frontId,
                () => void actions.open(tab)
              )
            }
          </TabFace>
        ))}
      </>
    )
  }
  // Without its heading, every project's own checkout would read "main".
  const title = ungrouped && worktree.isMainWorktree && project ? project : name
  const named = (icon: ReactNode) =>
    line({ icon, title }, place, worktree.displayName, true, () =>
      activateAndRevealWorkspace(worktree.id, {
        executionHostId: getWorktreeExecutionHostId(worktree, repo ?? undefined),
        revealInSidebar: false
      })
    )
  const front = tabs.find(({ id }) => id === frontId) ?? tabs[0]
  // Its live title would redraw a row that shows only the icon.
  if (front?.contentType === 'terminal') {
    return named(<Terminal className="size-full" />)
  }
  return front ? (
    <TabFace tab={front}>{({ icon }) => named(icon)}</TabFace>
  ) : (
    named(<Icon className="size-full" />)
  )
})

/** Hidden rows keep their last drawing. */
export const DrawnRows = memo(
  function DrawnRows({ view, children }: { view: AppStateView | null; children: ReactNode }) {
    return <AppStateViewContext.Provider value={view}>{children}</AppStateViewContext.Provider>
  },
  (previous, next) => next.view !== null && previous.view === next.view
)
