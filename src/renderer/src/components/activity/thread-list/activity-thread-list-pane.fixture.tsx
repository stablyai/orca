import { useRef } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ActivityThreadListPane } from './activity-thread-list-pane'
import { buildActivityThreadGroups } from './activity-thread-grouping'
import { activityThreadNeedsAttention } from '../threads/activity-thread-presentation'
import type { AgentPaneThread } from '../threads/activity-thread-types'

const worktree = {
  id: 'activity-fixture',
  repoId: 'fixture-repo',
  path: '/projects/orca/activity-fixture',
  head: 'abc123',
  branch: 'activity-fixture',
  isBare: false,
  isMainWorktree: false,
  displayName: 'Activity fixture',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

const repo = {
  id: 'fixture-repo',
  path: '/projects/acme-web',
  displayName: 'acme-web',
  badgeColor: 'var(--muted-foreground)',
  addedAt: 0
}

function thread(
  id: string,
  title: string,
  state: AgentPaneThread['currentAgentState'],
  minutesAgo: number
): AgentPaneThread {
  return {
    paneKey: `activity-fixture-${id}`,
    paneTitle: title,
    worktree,
    repo,
    tab: {
      id: `fixture-tab-${id}`,
      ptyId: null,
      worktreeId: worktree.id,
      title: 'Codex',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    },
    agentType: 'codex',
    currentAgentState: state,
    currentAgentEntry: null,
    responsePreview: '',
    latestTimestamp: Date.now() - minutesAgo * 60_000,
    latestEvent: null,
    events: [],
    unread: false
  }
}

const threads = [
  thread('working', 'Rebuild the release notes', 'working', 2),
  thread('blocked', 'Waiting on the deploy approval', 'blocked', 4),
  thread('waiting', 'Asking about the migration plan', 'waiting', 6),
  thread('done', 'Finished the sidebar review', null, 20)
]

function Pane({ onlyNeedsYou }: { onlyNeedsYou: boolean }) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const visible = onlyNeedsYou ? threads.filter(activityThreadNeedsAttention) : threads
  return (
    <div
      data-activity-fixture-pane={onlyNeedsYou ? 'needs-you' : 'all'}
      className="flex h-full min-h-0 w-[420px] flex-col rounded-lg border border-border bg-background"
    >
      <ActivityThreadListPane
        activityFilterInputRef={inputRef}
        query=""
        onQueryChange={() => {}}
        groupBy="status"
        onGroupByChange={() => {}}
        readFilter="all"
        onReadFilterChange={() => {}}
        needsYouOnly={onlyNeedsYou}
        onNeedsYouOnlyChange={() => {}}
        compactMode={false}
        showChildAgents={false}
        hasUnreadThreads={false}
        onCompactModeChange={() => {}}
        onShowChildAgentsChange={() => {}}
        onMarkAllThreadsRead={() => {}}
        hasCompletedThreads={false}
        onClearCompleted={() => {}}
        visibleThreadGroups={buildActivityThreadGroups(visible, 'status')}
        visibleThreadCount={visible.length}
        selectedPaneKey={null}
        onSelectThread={() => {}}
        onJumpToWorkspace={() => {}}
        onMarkThreadRead={() => {}}
        onMarkThreadUnread={() => {}}
        onMarkThreadsRead={() => {}}
        onMarkThreadsUnread={() => {}}
        canJumpToWorkspace={() => false}
        showFilterControls={false}
        showOptionsMenu
        showInlineActions={false}
      />
    </div>
  )
}

export const statusLists = defineFixture({
  width: 900,
  render: () => (
    <div className="flex items-start gap-4 bg-background p-3 text-foreground">
      <div className="flex flex-col gap-1.5">
        <div className="text-[11px] text-muted-foreground">All statuses</div>
        <div className="h-[420px]">
          <Pane onlyNeedsYou={false} />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <div className="text-[11px] text-muted-foreground">Needs you only</div>
        <div className="h-[420px]">
          <Pane onlyNeedsYou />
        </div>
      </div>
    </div>
  )
})
