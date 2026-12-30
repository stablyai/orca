import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ActivityThreadRow } from './activity-thread-row'
import { ActivityThreadHoverCardSummary } from '../thread-preview/activity-thread-hover-card-summary'
import type { AgentPaneThread } from '../threads/activity-thread-types'

function thread(minutesAgo: number, unread: boolean): AgentPaneThread {
  return {
    paneKey: `activity-fixture-${minutesAgo}`,
    paneTitle: 'Make the agent activity timestamp easier to scan',
    worktree: {
      id: 'activity-fixture',
      repoId: 'fixture-repo',
      path: '/projects/orca/activity-timestamp',
      head: 'abc123',
      branch: 'activity-timestamp',
      isBare: false,
      isMainWorktree: false,
      displayName: 'Activity timestamp',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    },
    repo: {
      id: 'fixture-repo',
      path: '/projects/acme-web',
      displayName: 'acme-web',
      badgeColor: 'var(--muted-foreground)',
      addedAt: 0
    },
    tab: {
      id: 'fixture-tab',
      ptyId: null,
      worktreeId: 'activity-fixture',
      title: 'Codex',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    },
    agentType: 'codex',
    currentAgentState: 'working',
    currentAgentEntry: null,
    responsePreview: 'Checking the activity card layout in light and dark mode.',
    latestTimestamp: Date.now() - minutesAgo * 60_000,
    latestEvent: null,
    events: [],
    unread
  }
}

function ActivityCards({ compactMode = false }: { compactMode?: boolean }) {
  return (
    <div className="space-y-2 bg-background p-2 text-foreground">
      {[thread(2, true), thread(125, false), thread(3000, false)].map((entry, index) => (
        <ActivityThreadRow
          key={entry.paneKey}
          thread={entry}
          selected={index === 1}
          compactMode={compactMode}
          canJump
          previewSuppressed
          onSelect={() => {}}
          onJump={() => {}}
          onMarkRead={() => {}}
          onMarkUnread={() => {}}
          onClear={() => {}}
        />
      ))}
    </div>
  )
}

export const full = defineFixture({
  width: 320,
  render: () => <ActivityCards />
})

export const narrowCompact = defineFixture({
  width: 240,
  render: () => <ActivityCards compactMode />
})

function HoverCards({ threads }: { threads: AgentPaneThread[] }) {
  return (
    <div className="space-y-3 bg-background p-2 text-foreground">
      {threads.map((entry) => (
        <div
          key={entry.paneKey}
          className="w-80 rounded-md border border-border bg-popover p-3 text-xs text-popover-foreground"
        >
          <ActivityThreadHoverCardSummary thread={entry} settings={null} canJumpToWorkspace />
        </div>
      ))}
    </div>
  )
}

const finished = thread(720, false)
const finishedChat: AgentPaneThread = {
  ...finished,
  paneTitle: 'Remote Chat Lost Image Attachments',
  worktree: { ...finished.worktree, displayName: 'remote-codex-lost-image-attached' },
  currentAgentState: null,
  // Chat replies arrive flattened and cut at 200 characters.
  responsePreview:
    'Fixed the attachment loss while remote Codex chats are opening. - Images and files now stay in your draft while the session starts. - Sending too early preserves your attachments. - Once the chat is r'
}

// The hover card body, framed like the real popover.
export const hoverCard = defineFixture({
  width: 360,
  render: () => <HoverCards threads={[finishedChat]} />
})

export const hoverCardStates = defineFixture({
  width: 360,
  render: () => (
    <HoverCards
      threads={[
        finishedChat,
        thread(2, true),
        {
          ...thread(6, false),
          agentType: 'claude',
          currentAgentState: 'waiting',
          paneTitle: 'Pick a test runner for the mobile package and migrate the existing suites',
          worktree: {
            ...finished.worktree,
            displayName: 'choose-mobile-package-test-runner-and-migrate-suites',
            hostId: 'ssh:build-box'
          },
          responsePreview: 'Which runner should I use?\n\n- **vitest** (matches web)\n- `jest`'
        },
        {
          ...thread(30, false),
          worktree: { ...finished.worktree, displayName: 'main', isMainWorktree: true },
          responsePreview: ''
        }
      ]}
    />
  )
})

const PORT_WORKTREE = { ...finishedChat.worktree, comment: 'Preview is up for design review.' }

/** The real card opened from its row, with notes and ports below the summary. */
function openCardWithPorts(expanded: boolean) {
  return defineFixture({
    width: 680,
    store: {
      worktreesByRepo: { [PORT_WORKTREE.repoId]: [PORT_WORKTREE] },
      workspacePortScansByKey: {
        'local:all': {
          platform: 'darwin',
          scannedAt: Date.now(),
          ports: [6769, 9514, 15336].map((port) => ({
            kind: 'workspace' as const,
            id: `port-${port}`,
            bindHost: '127.0.0.1',
            connectHost: 'localhost',
            port,
            pid: port,
            processName: port === 15336 ? 'node' : 'Electron',
            protocol: 'http' as const,
            owner: {
              worktreeId: PORT_WORKTREE.id,
              repoId: PORT_WORKTREE.repoId,
              displayName: PORT_WORKTREE.displayName,
              path: PORT_WORKTREE.path,
              confidence: 'cwd' as const
            }
          }))
        }
      }
    },
    interact: async (frame) => {
      frame.querySelector<HTMLElement>('[role="listitem"] button')?.focus()
      await new Promise((resolve) => setTimeout(resolve, 600))
      if (expanded) {
        document.querySelector<HTMLElement>('[data-slot="collapsible-trigger"]')?.click()
      }
    },
    render: () => (
      <div className="h-90 w-72 bg-background p-2 text-foreground">
        <ActivityThreadRow
          thread={{ ...finishedChat, worktree: PORT_WORKTREE }}
          selected
          compactMode
          canJump
          onSelect={() => {}}
          onJump={() => {}}
          onMarkRead={() => {}}
          onMarkUnread={() => {}}
        />
      </div>
    )
  })
}

export const openCardPorts = openCardWithPorts(false)
export const openCardPortsExpanded = openCardWithPorts(true)
