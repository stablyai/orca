import type { Bot } from '#shared/bot-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { UnifiedSidebarView } from '#shared/settings/unified-sidebar-view'
import { getGitHubPRCacheKeyCandidates } from '#shared/github/cache/github-cache-key'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { useCornerCards } from '@/lib/notifications/corner-card-turns'
import { useAppStore } from '@/store'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { hoverRow } from '../../../../component-fixtures/hover-row'
import { fixtureCos } from '../../../../component-fixtures/fixture-bot-panel'
import { stubBots } from '../../../../component-fixtures/fixture-bots'
import { subscribeThroughCall } from '../../../../component-fixtures/fixture-runtime-subscribe'
import { NotificationCardStack } from '../../../notifications/NotificationCardStack'
import { ThreadsStatusTipHost } from '../status-tip/ThreadsStatusTipHost'
import { finishCustomSnooze } from '../snooze/custom-snooze-request'
import { SidebarLoadingBoundary } from '../../SidebarLoadingStatus'
import SidebarWorkspaceOptionsMenu from '../../worktree-list/controls/SidebarWorkspaceOptionsMenu'
import {
  ARCHIVED,
  CLOSED,
  FOLDER,
  FOLDER_GROUP,
  NO_PROJECT_THREAD,
  OPEN_THREADS,
  PROJECT_GROUPS,
  REPOS,
  search,
  SNOOZE_RECORDS,
  SNOOZED,
  TERMINAL,
  WORKTREES
} from './unified-thread-list-fixture-data'
import { ARCHIVED_GROUP_KEY, SNOOZED_GROUP_KEY, WORKING_LANE_KEY } from './unified-thread-rows'
import UnifiedThreadList from './UnifiedThreadList'
import { NO_UNIFIED_THREADS, useUnifiedThreads } from './unified-threads-store'

type Options = {
  /** The thread in front; without one the workspace in front has none. */
  front?: string
  openArchived?: boolean
  openWorking?: boolean
  /** Snoozed threads, and one that woke. */
  snoozed?: 'folded' | 'open'
  /** More finished threads than Done has room for. */
  manyDone?: boolean
  /** A thread titled only by its agent. */
  unnamed?: boolean
  folded?: string[]
  /** Projects inside project groups, and a thread without a project. */
  grouped?: boolean
  /** The thread without a project is on another computer as well. */
  twoComputers?: boolean
  empty?: boolean
  /** Tabs and workspaces are still being restored. */
  restoring?: boolean
  width?: number
  height?: number
  /** What the pointer rests on. */
  hover?: string
}

const REVIEW_STATES: Record<string, 'open' | 'merged'> = {
  'docs-refresh': 'open',
  'retry-queue': 'merged'
}

const PR_CACHE = Object.fromEntries(
  REPOS.flatMap((repo) =>
    (WORKTREES[repo.id] ?? []).flatMap((worktree) => {
      const state = REVIEW_STATES[worktree.displayName]
      return state
        ? [
            [
              getGitHubPRCacheKeyCandidates(repo, worktree.branch.replace('refs/heads/', ''))[0],
              {
                data: {
                  number: 12,
                  title: worktree.displayName,
                  state,
                  url: 'https://example.com/pull/12',
                  checksStatus: 'success' as const,
                  updatedAt: '2026-01-01T00:00:00Z',
                  mergeable: 'UNKNOWN' as const
                },
                fetchedAt: Date.now()
              }
            ]
          ]
        : []
    })
  )
)

function seed(view: Partial<UnifiedSidebarView> | null, options: Options = {}): void {
  stubBots([])
  finishCustomSnooze(null)
  Reflect.set(window.api.runtime, 'subscribe', subscribeThroughCall)
  const front = OPEN_THREADS.find((thread) => thread.tab.id === options.front)
  const worktreeId = front?.worktree.id ?? search.id
  const { empty = false, grouped = false } = options
  const groupOf: Record<string, string> = grouped ? { shop: 'client', long: 'research' } : {}
  useAppStore.setState({
    repos: empty
      ? []
      : REPOS.map((repo) => ({ ...repo, projectGroupId: groupOf[repo.id] ?? null })),
    worktreesByRepo: empty ? {} : WORKTREES,
    prCache: PR_CACHE,
    projectGroups: empty ? [] : grouped ? PROJECT_GROUPS : [FOLDER_GROUP],
    folderWorkspaces: empty ? [] : [FOLDER],
    collapsedGroups: new Set([
      ...(options.openArchived ? [ARCHIVED_GROUP_KEY] : []),
      ...(options.openWorking ? [WORKING_LANE_KEY] : []),
      ...(options.snoozed === 'open' ? [SNOOZED_GROUP_KEY] : []),
      ...(options.folded ?? []).map((id) => `threads:project:repo:${id}`)
    ]),
    workspaceSessionReady: !options.restoring,
    startupWorktreeRefreshCompleted: !options.restoring,
    activeView: 'terminal',
    activeWorktreeId: worktreeId,
    activeWorkspaceKey: worktreeWorkspaceKey(worktreeId),
    ...(front
      ? {
          activeGroupIdByWorktree: { [worktreeId]: 'group' },
          groupsByWorktree: {
            [worktreeId]: [
              { id: 'group', worktreeId, activeTabId: front.tab.id, tabOrder: [front.tab.id] }
            ]
          },
          unifiedTabsByWorktree: {
            [worktreeId]: [
              {
                id: front.tab.id,
                entityId: front.tab.id,
                groupId: 'group',
                worktreeId,
                contentType: 'terminal',
                label: '',
                customLabel: null,
                color: null,
                sortOrder: 0,
                createdAt: 0
              }
            ]
          }
        }
      : {}),
    settings: {
      ...getDefaultSettings('/home/test'),
      ...(view ? { experimentalUnifiedSidebar: true, unifiedSidebarView: view } : undefined)
    }
  })
  const far: ExecutionHostId = 'runtime:devbox'
  const threads = empty
    ? []
    : [
        ...OPEN_THREADS.map((thread) =>
          options.unnamed && thread.tab.id === 'totals'
            ? { ...thread, paneTitle: '✳ Claude Code' }
            : thread
        ),
        ...(grouped ? [NO_PROJECT_THREAD] : []),
        ...(options.twoComputers
          ? [
              {
                ...NO_PROJECT_THREAD,
                paneKey: 'launch-far',
                worktree: { ...NO_PROJECT_THREAD.worktree, hostId: far }
              }
            ]
          : [])
      ]
  const terminals = view?.plainTerminals && !empty ? [TERMINAL] : []
  useUnifiedThreads.setState({
    ...NO_UNIFIED_THREADS,
    actions: {
      open: () => {},
      archive: () => {},
      restore: () => {},
      remove: () => {},
      snooze: async () => true,
      wake: () => {}
    },
    threadPanes: new Map(
      [...threads, ...terminals, ...SNOOZED].map((thread) => [thread.paneKey, 'open'])
    ),
    ...(options.snoozed
      ? {
          snoozed: SNOOZED.map((thread) => ({
            thread,
            until: SNOOZE_RECORDS.get(thread.paneKey)?.snoozedUntil ?? 0
          })),
          records: SNOOZE_RECORDS
        }
      : {}),
    threads,
    closed: empty ? [] : CLOSED,
    terminals,
    archived: empty
      ? []
      : options.manyDone
        ? Array.from({ length: 30 }, (_, index) => ({
            ...ARCHIVED[index % ARCHIVED.length],
            paneKey: `done-${index}`,
            paneTitle: `Finished thread ${index + 1}`
          }))
        : ARCHIVED
  })
}

function list(view: Partial<UnifiedSidebarView>, options: Options = {}) {
  return defineFixture({
    width: options.width ?? 300,
    setup: () => seed({ workspaces: false, ...view }, options),
    interact: options.hover
      ? (frame) => hoverRow(frame, options.hover ?? '')
      : options.restoring
        ? // The indicator waits before it shows.
          () => new Promise((resolve) => setTimeout(resolve, 400))
        : undefined,
    render: () => (
      <div
        className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
        style={{ height: options.height ?? 900 }}
      >
        <ConfirmationDialogProvider>
          <SidebarLoadingBoundary section="threads">
            <UnifiedThreadList />
          </SidebarLoadingBoundary>
        </ConfirmationDialogProvider>
      </div>
    )
  })
}

export const byProject = list({}, { front: 'totals', openArchived: true, height: 1080 })
export const flat = list({ threadGroupBy: 'none', plainTerminals: true }, { front: 'totals' })
export const terminalHover = list(
  { threadGroupBy: 'none', plainTerminals: true },
  { width: 238, hover: `[data-thread-list-row="${TERMINAL.paneKey}"] [data-thread-target]` }
)
export const byStatus = list(
  { threadGroupBy: 'agent-status', plainTerminals: true },
  { front: 'totals', height: 1080 }
)
export const byStatusWorkingOpen = list(
  { threadGroupBy: 'agent-status' },
  { front: 'totals', openWorking: true, height: 1080 }
)
export const byReview = list({ threadGroupBy: 'pr-status' })
export const doneFolded = list({}, { front: 'totals', height: 560 })
export const doneScrolls = list(
  {},
  { front: 'totals', openArchived: true, manyDone: true, height: 640 }
)
export const snoozedFolded = list({}, { front: 'totals', snoozed: 'folded', height: 760 })
export const snoozedOpen = list({}, { front: 'totals', snoozed: 'open', height: 1000 })
/** Both sections share the bottom half, however long one of them is. */
export const snoozedAndDone = list(
  {},
  { front: 'totals', snoozed: 'open', openArchived: true, manyDone: true, height: 900 }
)

async function openSnooze(frame: HTMLElement, pane: string): Promise<void> {
  const row = frame.querySelector(`[data-thread-list-row="${pane}"]`)
  row
    ?.querySelector('[data-activity-thread-control]')
    ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await new Promise((resolve) => setTimeout(resolve, 500))
}
export const snoozeMenu = {
  ...list({}, { front: 'totals', height: 760 }),
  width: 420,
  interact: (frame: HTMLElement) => openSnooze(frame, 'launch-currency')
}
export const wokeMenu = {
  ...list({}, { front: 'totals', snoozed: 'folded', height: 760 }),
  width: 420,
  interact: (frame: HTMLElement) => openSnooze(frame, 'launch-guide')
}
export const unnamedThread = list({}, { front: 'totals', unnamed: true, height: 480 })
export const narrow = list({ plainTerminals: true }, { front: 'totals', width: 220 })
export const grouped = list({}, { front: 'totals', grouped: true, height: 1080 })
export const twoComputers = list(
  {},
  { grouped: true, twoComputers: true, folded: ['orca', 'shop'], height: 640 }
)
/** The oldest thread is in front, so it stays out of "more". */
export const frontPastCap = list({}, { front: 'oldest' })
export const currentWorkspace = list({})
export const workspaceHoverCard = list({}, { hover: '[data-thread-target][aria-current]' })
export const workingThreadHoverCard = list(
  {},
  { front: 'totals', hover: '[aria-label^="Fix the failing totals"]', height: 480 }
)
export const folded = list({}, { folded: ['orca', 'shop'], height: 480 })
export const doneOpen = list({}, { openArchived: true, folded: ['orca', 'shop'], height: 640 })
export const fewerParts = list(
  { status: false, reviews: false, timestamp: false, projectName: false },
  { front: 'totals' }
)
export const empty = list({}, { empty: true, height: 240 })
export const restoringEmpty = list({}, { empty: true, restoring: true, height: 240 })
export const restoringSome = list({}, { front: 'totals', restoring: true, height: 480 })

function menu(view: Partial<UnifiedSidebarView> | null, bots: Bot[] = []) {
  return defineFixture({
    width: 340,
    setup: () => {
      seed(view)
      stubBots(bots)
      useAppStore.setState({ hideDefaultBranchWorkspace: true })
    },
    render: () => (
      <div className="flex h-180 justify-start p-2">
        <SidebarWorkspaceOptionsMenu />
      </div>
    ),
    interact: async (frame) => {
      frame
        .querySelector('button')
        ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      frame.querySelector('button')?.click()
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
  })
}

export const optionsOff = menu(null)
export const optionsCards = menu({ workspaces: true })
export const optionsThreads = menu({ workspaces: false })
export const optionsThreadsBots = menu({ workspaces: false }, [fixtureCos])
export const optionsThreadsUngrouped = menu({ workspaces: false, threadGroupBy: 'none' })

function statusTip(press?: string) {
  return defineFixture({
    width: 1000,
    setup: () => {
      seed({ workspaces: false, threadGroupBy: 'none' }, { front: 'totals' })
      window.api.settings.set = async (patch) => {
        const settings = { ...useAppStore.getState().settings!, ...patch }
        useAppStore.setState({ settings })
        return settings
      }
      useAppStore.setState({
        threadsStatusTipSeen: false,
        persistedUIReady: true,
        contextualToursOnboardingVisible: false,
        sidebarOpen: true
      })
      // Skips the break a promotion waits for.
      useCornerCards.setState({
        current: 'threads-status-tip',
        waiting: new Set(['threads-status-tip']),
        orcaUpdateShowing: false
      })
    },
    render: () => (
      <div className="relative flex h-180 bg-background [transform:translateZ(0)]">
        <div className="flex w-75 flex-col border-r border-border bg-worktree-sidebar text-worktree-sidebar-foreground">
          <div className="flex justify-end p-2">
            <SidebarWorkspaceOptionsMenu />
          </div>
          <ConfirmationDialogProvider>
            <UnifiedThreadList />
          </ConfirmationDialogProvider>
        </div>
        <NotificationCardStack>
          <ThreadsStatusTipHost nudgesAllowed />
        </NotificationCardStack>
      </div>
    ),
    interact: async (frame) => {
      await new Promise((resolve) => setTimeout(resolve, 600))
      if (press) {
        Array.from(frame.ownerDocument.querySelectorAll('button'))
          .find((button) => button.textContent === press)
          ?.click()
        await new Promise((resolve) => setTimeout(resolve, 600))
      }
    }
  })
}
export const statusTipShown = statusTip()
export const statusTipAccepted = statusTip('Group by status')
