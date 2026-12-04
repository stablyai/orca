// Group by Host against the Hosts filter: three hosts (build-server offline) and two clones of one repo on this Mac.
import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { stubBots } from '../../../../component-fixtures/fixture-bots'
import type { AppState } from '@/store/types'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { SshConnectionState } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import SidebarHeader from '../../chrome/SidebarHeader'
import WorktreeList from './WorktreeList'

function repo(id: string, displayName: string, badgeColor: string, connectionId?: string): Repo {
  return { id, path: `/work/${id}`, displayName, badgeColor, addedAt: 0, connectionId }
}

const REPOS = [
  repo('orca', 'orca', '#3b82f6'),
  repo('orca-2', 'orca-2', '#3b82f6'),
  repo('django', 'django-app', '#0c4b33'),
  repo('orca-devbox', 'orca', '#3b82f6', 'devbox'),
  repo('notes', 'notes', '#a855f7', 'devbox'),
  repo('orca-build', 'orca', '#3b82f6', 'build-server')
]

function workspace(id: string, repoId: string, displayName: string, minutesAgo: number): Worktree {
  return {
    id: `${repoId}::/work/${id}`,
    repoId,
    path: `/work/${id}`,
    head: 'abc123',
    branch: `refs/heads/${id}`,
    isBare: false,
    isMainWorktree: false,
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: Date.now() - minutesAgo * 60_000
  }
}

const WORKSPACES = [
  workspace('host-chips', 'orca', 'Host chips', 2),
  workspace('release', 'orca-2', 'Release v1.4', 9),
  workspace('checkouts', 'orca', 'Checkouts list', 25),
  workspace('django-5', 'django', 'Upgrade to Django 5', 60),
  workspace('reconnect', 'orca-devbox', 'Reconnect lane', 4),
  workspace('notes', 'notes', 'Weekly notes', 180),
  workspace('perf', 'orca-build', 'Nightly perf scan', 600)
]

function sshState(targetId: string, status: SshConnectionState['status']): SshConnectionState {
  return { targetId, status, error: null, reconnectAttempt: 0 }
}

function store(view: Partial<AppState>): Partial<AppState> {
  return {
    repos: REPOS,
    worktreesByRepo: Object.fromEntries(
      REPOS.map((entry) => [entry.id, WORKSPACES.filter((item) => item.repoId === entry.id)])
    ),
    sshTargetLabels: new Map([
      ['devbox', 'devbox'],
      ['build-server', 'build-server']
    ]),
    sshConnectionStates: new Map([
      ['devbox', sshState('devbox', 'connected')],
      ['build-server', sshState('build-server', 'disconnected')]
    ]),
    sortBy: 'recent',
    ...view
  }
}

function Sidebar(): React.JSX.Element {
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  return (
    <ConfirmationDialogProvider>
      <div
        data-sidebar-window=""
        className="flex flex-col overflow-hidden bg-worktree-sidebar text-worktree-sidebar-foreground"
        style={{ height: 440 }}
      >
        <SidebarHeader collapsible onWorkspaceBoardMenuOpenChange={() => {}} />
        <div className="flex min-h-0 flex-1 flex-col">
          <WorktreeList scrollOffsetRef={scrollOffsetRef} scrollAnchorRef={scrollAnchorRef} />
        </div>
      </div>
    </ConfirmationDialogProvider>
  )
}

/** Group by Host: a section per host, flat rows with project badges, no host chips. */
export const groupByHost = defineFixture({
  width: 320,
  setup: () => stubBots([]),
  store: store({ groupBy: 'repo', groupByHost: true }),
  render: () => <Sidebar />
})

/** devbox collapsed through its saved host:<id> key. */
export const groupByHostCollapsed = defineFixture({
  width: 320,
  setup: () => stubBots([]),
  store: store({
    groupBy: 'repo',
    groupByHost: true,
    collapsedGroups: new Set(['host:ssh:devbox'])
  }),
  render: () => <Sidebar />
})

/** Two hosts ticked under Group by Project: rows are filtered, no host sections. */
export const hostsFilterByProject = defineFixture({
  width: 320,
  setup: () => stubBots([]),
  store: store({
    groupBy: 'repo',
    groupByHost: false,
    visibleWorkspaceHostIds: ['local', 'ssh:devbox'],
    workspaceHostScope: 'all'
  }),
  render: () => <Sidebar />
})

/** The options menu with Host picked in Group by. */
export const groupByMenu = defineFixture({
  width: 320,
  setup: () => stubBots([]),
  store: store({ groupBy: 'repo', groupByHost: true }),
  render: () => (
    <div style={{ height: 620 }}>
      <Sidebar />
    </div>
  ),
  interact: async (frame) => {
    frame
      .querySelector('button[aria-label^="Workspace options"]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
      )
    await new Promise((resolve) => setTimeout(resolve, 600))
  }
})
