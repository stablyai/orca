import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import WorktreeCard from './workspace-card/surface/WorktreeCard'
import * as agentExpansion from './workspace-card/activity/worktree-card-agents-expansion-state'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from './worktree-card-slot-fixture-seeds'

const UNREAD_MARKS: WorkspaceSeed[] = [
  {
    id: 'wt-marks-one',
    name: 'docs-typo-sweep',
    manualUnread: true,
    lastActivityMinutesAgo: 6,
    agents: [
      { agentType: 'claude', state: 'done', minutesAgo: 6, unread: true, message: 'Fixed 14 typos' }
    ]
  },
  {
    id: 'wt-marks-mixed',
    name: 'terminal-resize-fix',
    agents: [
      { agentType: 'codex', state: 'working', minutesAgo: 1, message: 'Running the resize suite' },
      {
        agentType: 'claude',
        state: 'done',
        minutesAgo: 4,
        unread: true,
        message: 'Traced the bug'
      },
      { agentType: 'opencode', state: 'done', minutesAgo: 9, message: 'Checked the trace' }
    ]
  },
  {
    id: 'wt-marks-overflow',
    name: 'provider-matrix',
    agents: [
      { agentType: 'claude', state: 'blocked', minutesAgo: 2, prompt: 'Pick a provider' },
      { agentType: 'codex', state: 'done', minutesAgo: 5, failed: true, message: 'Usage limit' },
      { agentType: 'opencode', state: 'working', minutesAgo: 1, message: 'Running the matrix' },
      { agentType: 'cursor', state: 'done', minutesAgo: 8, unread: true, message: 'Row 3 passes' },
      { agentType: 'claude', state: 'done', minutesAgo: 9, unread: true, message: 'Row 4 passes' }
    ]
  },
  {
    id: 'wt-marks-manual',
    name: 'release-1.4-notes',
    agents: [{ agentType: 'codex', state: 'done', minutesAgo: 30, message: 'Drafted the notes' }],
    manualUnread: true,
    lastActivityMinutesAgo: 27
  },
  {
    id: 'wt-marks-manual-working',
    name: 'billing-webhooks',
    agents: [{ agentType: 'claude', state: 'working', minutesAgo: 3, message: 'Adding retries' }],
    manualUnread: true,
    lastActivityMinutesAgo: 3
  },
  {
    id: 'wt-marks-no-agent',
    name: 'try-the-new-sidebar',
    agents: [],
    manualUnread: true,
    lastActivityMinutesAgo: 12
  },
  {
    id: 'wt-marks-read',
    name: 'image-cache-cleanup',
    agents: [{ agentType: 'claude', state: 'done', minutesAgo: 41, message: 'Merged' }],
    lastActivityMinutesAgo: 41
  }
]

const HAND_MARKED = ['wt-marks-manual', 'wt-marks-manual-working', 'wt-marks-no-agent']

function seedMarks(): void {
  seedWorkspaces(UNREAD_MARKS, now)
  useAppStore.setState({
    workspacesMarkedUnreadByUser: Object.fromEntries(
      HAND_MARKED.map((id) => [composeWorktreeHostIdentity('local', id), true as const])
    )
  })
}

const now = Date.now()
const WORKTREES = UNREAD_MARKS.map((seed) => makeWorktree(seed, now))

export const folded = defineFixture({
  width: 320,
  setup: seedMarks,
  render: () => (
    <div className="flex flex-col gap-0.5 bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
      {WORKTREES.map((worktree) => (
        <WorktreeCard
          key={worktree.id}
          worktree={worktree}
          repo={FIXTURE_REPO}
          isActive={worktree.id === 'wt-marks-mixed'}
          contentIndent={20}
          flushSurface
          nativeDragEnabled={false}
        />
      ))}
    </div>
  )
})

export const narrow = defineFixture({ ...folded, width: 200 })

export const expanded = defineFixture({
  ...folded,
  setup: () => {
    seedMarks()
    UNREAD_MARKS.forEach((seed) =>
      agentExpansion.seedWorktreeAgentExpansionStateForTests(seed.id, {
        expandedLineageParents: new Set<string>(),
        expandedIdleChildGroups: new Set<string>(),
        compactRootListExpanded: true
      })
    )
  }
})
