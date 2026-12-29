import { stubBots } from '../../../../component-fixtures/fixture-bots'
import { useRef } from 'react'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { useAppStore } from '@/store'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktree
} from '#shared/folder-workspaces/folder-workspace-worktree'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  FIXTURE_REPO,
  makeWorktree,
  MINUTE,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'
import { NO_UNIFIED_THREADS, useUnifiedThreads } from '../../threads/unified/unified-threads-store'
import type { SidebarThread } from '../../threads/thread-record'
import { TERMINAL } from '../../threads/unified/unified-thread-list-fixture-data'
import WorktreeList from '../listing/WorktreeList'
import { WorktreeListShortcutKeyboard } from '../navigation/WorktreeListShortcutKeyboard'

const now = Date.now()
const GROUP = 'thread-home-group'
const HOME = '22222222-2222-4222-8222-222222222222'
const OWN = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444']

const folder = (id: string, name: string, path: string, order: number): FolderWorkspace => ({
  id,
  projectGroupId: GROUP,
  name,
  folderPath: path,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: order,
  lastActivityAt: now - (5 - order) * 60 * MINUTE,
  createdAt: now,
  updatedAt: now
})

const seeds: WorkspaceSeed[] = [
  {
    id: `folder:${OWN[0]}`,
    name: 'Plan the offsite',
    agents: [{ agentType: 'claude', state: 'done', minutesAgo: 3, prompt: 'Plan the offsite' }]
  },
  {
    id: `folder:${OWN[1]}`,
    name: 'New thread',
    agents: [{ agentType: 'codex', state: 'done', minutesAgo: 60, prompt: 'Compare the quotes' }]
  },
  {
    id: `folder:${HOME}`,
    name: 'Home',
    agents: [
      { agentType: 'claude', state: 'done', minutesAgo: 1500, prompt: 'Summarize the call notes' },
      { agentType: 'claude', state: 'working', minutesAgo: 2, prompt: 'Draft the launch email' },
      {
        agentType: 'claude',
        state: 'waiting',
        minutesAgo: 9,
        prompt: 'Which of these three venues has room for forty people in March?'
      },
      { agentType: 'codex', state: 'done', minutesAgo: 70, prompt: 'Rename photos', unread: true }
    ]
  }
]

const home = folder(HOME, 'Home', '/data/threads/home', 1)
const homeIdentity = getFolderWorkspaceHostIdentity(home)
const shellThread: SidebarThread = {
  ...TERMINAL,
  tab: { ...TERMINAL.tab, id: `folder-${HOME}-shell`, worktreeId: `folder:${HOME}` },
  paneKey: `shell-folder-${HOME}-shell`,
  paneTitle: 'Terminal 1',
  worktree: getFolderWorkspaceWorktree(home),
  repo: null
}

function List(): React.JSX.Element {
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor | null>(null)
  return (
    <div className="flex h-120 flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
      <WorktreeList visible scrollOffsetRef={scrollOffsetRef} scrollAnchorRef={scrollAnchorRef} />
    </div>
  )
}

function list({
  style = 'minimal',
  homeName = 'Home',
  front,
  child = false,
  terminal = false,
  full = false,
  width = 300,
  settings: extra,
  interact
}: {
  style?: 'minimal' | 'pr' | 'classic' | 'compact'
  homeName?: string
  /** Which of the shared folder's agents is in the tab in front; -1 is its shell. */
  front?: number
  /** The second agent started the fourth. */
  child?: boolean
  terminal?: boolean
  full?: boolean
  width?: number
  settings?: Partial<GlobalSettings>
  interact?: (frame: HTMLElement) => Promise<void>
} = {}) {
  return defineFixture({
    width,
    setup: () => {
      stubBots([])
      seedWorkspaces(seeds, now)
      const worktreeId = `folder:${HOME}`
      const tabId = front === undefined || front < 0 ? null : `folder-${HOME}-tab-${front}`
      useAppStore.setState((state) => ({
        settings: {
          ...getDefaultSettings('/home/me'),
          experimentalUnifiedSidebar: true,
          experimentalNewWorktreeCardStyle: style === 'minimal' || style === 'pr',
          experimentalWorktreeCardV2: style === 'minimal',
          compactWorktreeCards: style === 'compact',
          ...extra
        },
        groupBy: 'repo',
        agentActivityDisplayMode: full ? 'full' : 'compact',
        repos: [FIXTURE_REPO],
        worktreesByRepo: {
          [FIXTURE_REPO.id]: [makeWorktree({ id: 'wt', name: 'fix-login', agents: [] }, now)]
        },
        folderWorkspaces: [
          folder(OWN[0], 'Plan the offsite', `/data/threads/${OWN[0]}`, 3),
          folder(OWN[1], 'New thread', `/data/threads/${OWN[1]}`, 2),
          { ...home, name: homeName }
        ],
        ...(front === undefined
          ? {}
          : {
              activeWorktreeId: worktreeId,
              activeGroupIdByWorktree: { [worktreeId]: `${worktreeId}-group` },
              groupsByWorktree: {
                [worktreeId]: [
                  {
                    id: `${worktreeId}-group`,
                    worktreeId,
                    activeTabId: tabId ?? `folder-${HOME}-shell`,
                    tabOrder: state.unifiedTabsByWorktree[worktreeId].map((tab) => tab.id)
                  }
                ]
              },
              activeWorkspaceKey: worktreeId,
              activeView: 'terminal',
              activeTabType: 'terminal',
              activeTabId: tabId ?? `folder-${HOME}-shell`,
              terminalLayoutsByTabId: tabId
                ? {
                    [tabId]: {
                      root: null,
                      activeLeafId: `00000000-0000-4000-8000-00000000000${front}`,
                      expandedLeafId: null
                    }
                  }
                : state.terminalLayoutsByTabId
            })
      }))
      if (child) {
        const pane = (index: number) =>
          `folder-${HOME}-tab-${index}:00000000-0000-4000-8000-00000000000${index}`
        useAppStore.setState(({ agentStatusByPaneKey: all }) => {
          const entry = all.get(pane(3))
          const orchestration = { taskId: 'task', dispatchId: 'd', parentPaneKey: pane(1) }
          return entry
            ? {
                agentStatusByPaneKey: all.replace([...all, [pane(3), { ...entry, orchestration }]])
              }
            : {}
        })
      }
      const statuses = useAppStore.getState().agentStatusByPaneKey
      useUnifiedThreads.setState({
        ...NO_UNIFIED_THREADS,
        projection: statuses.projection,
        actions: {
          open: () => {},
          archive: () => {},
          restore: () => {},
          remove: () => {},
          snooze: async () => false,
          wake: () => {}
        },
        threadPanes: new Map([...statuses.keys()].map((key) => [key, 'open'])),
        terminalsByWorkspace: new Map(terminal ? [[homeIdentity, [shellThread]]] : [])
      })
    },
    render: () => (
      <ConfirmationDialogProvider>
        <WorktreeListShortcutKeyboard>
          <List />
        </WorktreeListShortcutKeyboard>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      // The first frame has no height to fill yet.
      for (let tries = 0; tries < 60 && !frame.querySelector('[role="option"]'); tries += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 50))
      }
      await interact?.(frame)
    }
  })
}

export const minimal = list()
export const front = list({ front: 0 })
export const frontShell = list({ front: -1 })
export const narrow = list({ width: 220 })
export const prFocused = list({ style: 'pr', front: 0 })
export const classic = list({ style: 'classic', front: 0 })
export const compact = list({ style: 'compact', front: 0 })
export const renamed = list({ homeName: 'Scratch' })
export const fullRows = list({ settings: {}, full: true })
export const collapsedChild = list({ child: true, front: 3 })
export const subAgents = list({
  child: true,
  interact: async (frame) => {
    frame.querySelector<HTMLElement>('[data-agent-child-disclosure-button]')?.click()
    await new Promise((resolve) => window.setTimeout(resolve, 400))
  }
})
export const terminals = list({
  terminal: true,
  front: -1,
  settings: { unifiedSidebarView: { plainTerminals: true } }
})
export const menu = list({
  interact: async (frame) => {
    const row = frame.querySelector('[data-shared-home-thread]')
    const at = row?.getBoundingClientRect()
    row?.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: (at?.left ?? 0) + 60,
        clientY: (at?.top ?? 0) + 20
      })
    )
    await new Promise((resolve) => window.setTimeout(resolve, 1200))
  }
})
