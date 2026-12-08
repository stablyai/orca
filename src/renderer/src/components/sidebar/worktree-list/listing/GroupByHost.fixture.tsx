// Group by Host against the Hosts filter: three hosts (build-server offline).
import { useRef } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { stubBots } from '../../../../component-fixtures/fixture-bots'
import type { AppState } from '@/store/types'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import SidebarHeader from '../../chrome/SidebarHeader'
import WorktreeList from './WorktreeList'

const repo = (id: string, displayName: string, connectionId?: string): Repo => ({
  id,
  path: `/work/${id}`,
  displayName,
  badgeColor: '#3b82f6',
  addedAt: 0,
  connectionId
})

const REPOS = [
  repo('orca', 'orca'),
  repo('docs', 'docs'),
  repo('api', 'api', 'devbox'),
  repo('web', 'web', 'devbox'),
  repo('perf', 'perf-lab', 'build-server')
]

const workspace = (
  repoId: string,
  branch: string,
  displayName: string,
  minutesAgo: number,
  isMainWorktree = false
): Worktree => {
  const path = isMainWorktree ? `/work/${repoId}` : `/work/${repoId}-${branch}`
  return {
    id: `${repoId}::${path}`,
    repoId,
    path,
    head: 'abc123',
    branch: `refs/heads/${branch}`,
    isBare: false,
    isMainWorktree,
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

// Primary checkouts are named after their branch, so only the project name tells them apart.
const WORKSPACES = [
  workspace('orca', 'main', 'main', 2, true),
  workspace('orca', 'host-chips', 'Host chips', 3),
  workspace('docs', 'main', 'main', 5, true),
  workspace('api', 'master', 'master', 4, true),
  workspace('web', 'main', 'Storefront', 6, true),
  workspace('perf', 'main', 'main', 600, true)
]

const store = (view: Partial<AppState>): Partial<AppState> => ({
  repos: REPOS,
  worktreesByRepo: Object.fromEntries(
    REPOS.map((entry) => [entry.id, WORKSPACES.filter((item) => item.repoId === entry.id)])
  ),
  sshTargetLabels: new Map([
    ['devbox', 'devbox'],
    ['build-server', 'build-server']
  ]),
  sshConnectionStates: new Map([
    ['devbox', { targetId: 'devbox', status: 'connected', error: null, reconnectAttempt: 0 }],
    [
      'build-server',
      { targetId: 'build-server', status: 'disconnected', error: null, reconnectAttempt: 0 }
    ]
  ]),
  sortBy: 'recent',
  ...view
})

function Sidebar(): React.JSX.Element {
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  return (
    <ConfirmationDialogProvider>
      <div
        data-sidebar-window=""
        className="flex flex-col overflow-hidden bg-worktree-sidebar text-worktree-sidebar-foreground"
        style={{ height: 520 }}
      >
        <SidebarHeader collapsible onWorkspaceBoardMenuOpenChange={() => {}} />
        <div className="flex min-h-0 flex-1 flex-col">
          <WorktreeList scrollOffsetRef={scrollOffsetRef} scrollAnchorRef={scrollAnchorRef} />
        </div>
      </div>
    </ConfirmationDialogProvider>
  )
}

const makeFixture = (view: Partial<AppState>) =>
  defineFixture({
    width: 320,
    setup: () => stubBots([]),
    store: store(view),
    render: () => <Sidebar />
  })

export const groupByHost = makeFixture({ groupBy: 'repo', groupByHost: true })

export const hostsFilterByProject = makeFixture({
  groupBy: 'repo',
  groupByHost: false,
  visibleWorkspaceHostIds: ['local', 'ssh:devbox'],
  workspaceHostScope: 'all'
})
