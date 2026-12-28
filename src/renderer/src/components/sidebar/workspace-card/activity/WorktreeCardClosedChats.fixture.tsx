import { useEffect, type ReactNode } from 'react'
import { useAppStore } from '@/store'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import {
  FIXTURE_REPO,
  MINUTE,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '../../worktree-card-slot-fixture-seeds'
import WorktreeCard from '../surface/WorktreeCard'
import WorktreeCardAgents from './WorktreeCardAgents'
import { WorktreeCardLineActivity } from '../details/worktree-card-line-activity'
import { seedWorktreeAgentExpansionStateForTests } from './worktree-card-agents-expansion-state'
import type { AgentSessionClosedChat } from '#shared/agent-session/agent-session-wire'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'

const now = Date.now()

const open = (minutesAgo: number, prompt: string): WorkspaceSeed['agents'][number] => ({
  agentType: 'claude',
  state: 'working',
  minutesAgo,
  prompt
})

const SEEDS: WorkspaceSeed[] = [
  {
    id: 'closed-mixed',
    name: 'retained-chats',
    agents: [open(90, 'Wire the status feed'), open(20, 'Review the landing path')]
  },
  { id: 'closed-many', name: 'sidebar-order', agents: [open(45, 'Sort rows by creation')] },
  { id: 'closed-only', name: 'docs-typo-sweep', agents: [] },
  { id: 'done-only', name: 'release-notes', agents: [] }
]

type ClosedSeed = {
  sessionId: string
  workspaceId: string
  createdMinutesAgo: number
  closedMinutesAgo: number
  doneMinutesAgo?: number
  prompt: string
  agent?: AgentSessionClosedChat['agent']
}

const CLOSED: ClosedSeed[] = [
  {
    sessionId: 'named',
    workspaceId: 'closed-mixed',
    createdMinutesAgo: 120,
    closedMinutesAgo: 8,
    prompt: 'why does the sidebar lose closed chats'
  },
  {
    sessionId: 'forked',
    workspaceId: 'closed-mixed',
    createdMinutesAgo: 60,
    closedMinutesAgo: 30,
    prompt: 'try the other approach',
    agent: 'codex'
  },
  ...['Audit the close paths', 'Check the paired host', 'Draft the notes', 'Profile the list'].map(
    (prompt, index) => ({
      sessionId: `many-${index}`,
      workspaceId: 'closed-many',
      createdMinutesAgo: 200 - index * 40,
      closedMinutesAgo: 70 - index * 12,
      prompt
    })
  ),
  {
    sessionId: 'many-long',
    workspaceId: 'closed-many',
    createdMinutesAgo: 10,
    closedMinutesAgo: 3,
    prompt:
      'Explain why the workspace selection is kept when the last chat closes\nand more detail below'
  },
  {
    sessionId: 'only-a',
    workspaceId: 'closed-only',
    createdMinutesAgo: 3000,
    closedMinutesAgo: 1600,
    prompt: 'Fix typos across docs/'
  },
  {
    sessionId: 'only-b',
    workspaceId: 'closed-only',
    createdMinutesAgo: 400,
    closedMinutesAgo: 95,
    prompt: 'Summarize the open review comments',
    agent: 'codex'
  },
  ...['Name the closed state', 'Compare with Session History'].map((prompt, index) => ({
    sessionId: `done-${index}`,
    workspaceId: 'closed-mixed',
    createdMinutesAgo: 500 - index * 100,
    closedMinutesAgo: 240,
    doneMinutesAgo: 200 - index * 160,
    prompt
  })),
  {
    sessionId: 'done-only',
    workspaceId: 'done-only',
    createdMinutesAgo: 900,
    closedMinutesAgo: 700,
    doneMinutesAgo: 700,
    prompt: 'Write the release notes',
    agent: 'codex'
  }
]

const NAMES = [
  { sessionId: 'named', conversationName: 'Retain closed chats', forkedFrom: null },
  {
    sessionId: 'forked',
    conversationName: 'Retain closed chats',
    forkedFrom: { sessionId: 'named', plainName: true }
  }
]

/** Answers the host's status subscription the way a current host does: names, then the status. */
function stubStatusFeed(): void {
  const runtime = window.api.runtime
  const subscribe = runtime.subscribe.bind(runtime)
  runtime.subscribe = async (request, onResponse) => {
    if (request.method !== 'agentSession.subscribeStatus') {
      return subscribe(request, onResponse)
    }
    const send = (result: unknown): void =>
      onResponse({ id: 'fixture', ok: true, result, _meta: { runtimeId: 'fixture' } })
    setTimeout(() => {
      send({ type: 'snapshot', sessions: [], namingActiveSessionIds: [], conversationNames: NAMES })
      send({
        type: 'snapshot',
        sessions: [],
        closedChats: CLOSED.map((chat) => ({
          sessionId: chat.sessionId,
          workspaceId: chat.workspaceId,
          agent: chat.agent ?? 'claude',
          createdAt: now - chat.createdMinutesAgo * MINUTE,
          closedAt: now - chat.closedMinutesAgo * MINUTE,
          ...(chat.doneMinutesAgo === undefined
            ? {}
            : { doneAt: now - chat.doneMinutesAgo * MINUTE }),
          prompt: chat.prompt
        }))
      })
    })
    return { unsubscribe: () => {}, sendBinary: () => {} }
  }
}

/** Only a chat's row can move to Done; the seeded agents run in terminals. */
function seedOpenChat(workspaceId: string, sessionId: string, prompt: string): void {
  const paneKey = chatPaneKey(sessionId)
  const tabId = `${workspaceId}-chat`
  useAppStore.setState((state) => ({
    unifiedTabsByWorktree: {
      ...state.unifiedTabsByWorktree,
      [workspaceId]: [
        ...(state.unifiedTabsByWorktree[workspaceId] ?? []),
        {
          id: tabId,
          entityId: sessionId,
          groupId: `${workspaceId}-group`,
          worktreeId: workspaceId,
          executionHostId: 'local',
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          label: prompt,
          customLabel: null,
          color: null,
          sortOrder: 9,
          createdAt: now - 15 * MINUTE
        }
      ]
    },
    agentStatusByPaneKey: state.agentStatusByPaneKey.replace([
      ...state.agentStatusByPaneKey,
      [
        paneKey,
        {
          state: 'done',
          prompt,
          updatedAt: now,
          stateStartedAt: now - 4 * MINUTE,
          agentType: 'claude',
          paneKey,
          tabId,
          worktreeId: workspaceId,
          stateHistory: []
        }
      ]
    ]),
    acknowledgedAgentsByPaneKey: { ...state.acknowledgedAgentsByPaneKey, [paneKey]: now },
    agentStatusEpoch: state.agentStatusEpoch + 1
  }))
}

function setup(listOpen: boolean, cardStyle: 'classic' | 'minimal' = 'classic') {
  return () => {
    seedWorkspaces(SEEDS, now)
    seedOpenChat('closed-mixed', 'open-chat', 'Move finished chats out of the way')
    stubStatusFeed()
    for (const seed of SEEDS) {
      seedWorktreeAgentExpansionStateForTests(seed.id, {
        expandedLineageParents: new Set(),
        expandedIdleChildGroups: new Set(),
        compactRootListExpanded: listOpen
      })
    }
    useAppStore.setState((state) => ({
      settings: state.settings
        ? { ...state.settings, experimentalNewWorktreeCardStyle: cardStyle === 'minimal' }
        : state.settings
    }))
  }
}

function FollowStatusFeed({ children }: { children: ReactNode }) {
  useEffect(() => getStructuredAgentSessionStatusFeed({ kind: 'local' }).followPassively(), [])
  return children
}

function list(ids: readonly string[]) {
  return (
    <FollowStatusFeed>
      <div className="flex flex-col gap-2 bg-worktree-sidebar p-2 text-worktree-sidebar-foreground">
        {ids.map((id) => (
          <WorktreeCardAgents key={id} worktreeId={id} />
        ))}
      </div>
    </FollowStatusFeed>
  )
}

function cards(ids: readonly string[]) {
  return (
    <FollowStatusFeed>
      <div className="flex flex-col gap-0.5 bg-worktree-sidebar py-1.5 text-worktree-sidebar-foreground">
        {SEEDS.filter((seed) => ids.includes(seed.id)).map((seed) => (
          <WorktreeCard
            key={seed.id}
            worktree={makeWorktree(seed, now)}
            repo={FIXTURE_REPO}
            isActive={false}
            contentIndent={20}
            flushSurface
            nativeDragEnabled={false}
          />
        ))}
      </div>
    </FollowStatusFeed>
  )
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 300))
const ALL = SEEDS.map((seed) => seed.id)

export const compact = defineFixture({
  width: 300,
  store: { agentActivityDisplayMode: 'compact' },
  setup: setup(true),
  render: () => list(ALL),
  interact: settle
})

export const compactSummaryFolded = defineFixture({
  width: 300,
  store: { agentActivityDisplayMode: 'compact' },
  setup: setup(false),
  render: () => list(['closed-mixed', 'closed-only']),
  interact: settle
})

const unfoldDone = async (frame: HTMLElement): Promise<void> => {
  await settle()
  for (const fold of frame.querySelectorAll<HTMLElement>(
    '[role="treeitem"][aria-expanded="false"]'
  )) {
    fold.click()
  }
  await settle()
}

export const doneExpanded = defineFixture({
  width: 300,
  store: { agentActivityDisplayMode: 'compact' },
  setup: setup(true),
  render: () => list(['closed-mixed', 'done-only']),
  interact: unfoldDone
})

export const doneExpandedDetailed = defineFixture({
  width: 300,
  store: { agentActivityDisplayMode: 'full' },
  setup: setup(true),
  render: () => list(['closed-mixed', 'done-only']),
  interact: unfoldDone
})

export const moreClosedExpanded = defineFixture({
  width: 300,
  store: { agentActivityDisplayMode: 'compact' },
  setup: setup(true),
  render: () => list(['closed-many']),
  interact: async (frame) => {
    await settle()
    frame.querySelector<HTMLElement>('[role="treeitem"][aria-expanded="false"]')?.click()
    await settle()
  }
})

export const detailed = defineFixture({
  width: 300,
  store: { agentActivityDisplayMode: 'full' },
  setup: setup(true),
  render: () => list(ALL),
  interact: settle
})

export const narrowFocusedRow = defineFixture({
  width: 220,
  store: { agentActivityDisplayMode: 'compact' },
  setup: setup(true),
  render: () => list(['closed-mixed']),
  interact: async (frame) => {
    await settle()
    frame.querySelector<HTMLElement>('[data-closed-chat-row]')?.focus()
    await settle()
  }
})

/** Focus shows the same check mark as hover. */
const openChatRowFocused = (agentActivityDisplayMode: 'compact' | 'full') =>
  defineFixture({
    width: 320,
    store: { agentActivityDisplayMode },
    setup: setup(true, 'minimal'),
    render: () => cards(['closed-mixed']),
    interact: async (frame) => {
      await settle()
      const rows = [...frame.querySelectorAll<HTMLElement>('[data-workspace-agent-row]')]
      rows.find((row) => row.textContent?.includes('Move finished'))?.focus()
      await settle()
    }
  })
export const openRowFocused = openChatRowFocused('compact')
export const openRowFocusedDetailed = openChatRowFocused('full')

export const rowMenu = defineFixture({
  width: 300,
  store: { agentActivityDisplayMode: 'compact' },
  setup: setup(true),
  render: () => (
    <ConfirmationDialogProvider>
      <div className="h-52">{list(['closed-only'])}</div>
    </ConfirmationDialogProvider>
  ),
  interact: async (frame) => {
    await settle()
    const row = frame.querySelector<HTMLElement>('[data-closed-chat-row]')
    const box = row?.getBoundingClientRect()
    row?.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        clientX: (box?.left ?? 0) + 40,
        clientY: (box?.bottom ?? 0) - 4
      })
    )
    await settle()
  }
})

export const minimalCardFolded = defineFixture({
  width: 320,
  store: { agentActivityDisplayMode: 'compact' },
  setup: setup(false, 'minimal'),
  render: () => cards(['closed-mixed', 'closed-only', 'done-only']),
  interact: settle
})

export const minimalCardExpanded = defineFixture({
  width: 320,
  store: { agentActivityDisplayMode: 'compact' },
  setup: setup(true, 'minimal'),
  render: () => cards(['closed-mixed', 'closed-only']),
  interact: settle
})

/** What a one-line card's details show, with and without an open agent. */
export const lineDetails = defineFixture({
  width: 320,
  store: { agentActivityDisplayMode: 'compact' },
  setup: setup(true),
  render: () => (
    <FollowStatusFeed>
      <div className="flex flex-col gap-3 bg-popover p-3 text-popover-foreground">
        {['closed-mixed', 'closed-only', 'done-only'].map((id) => (
          <WorktreeCardLineActivity
            key={id}
            worktreeId={id}
            executionHostId="local"
            workspaceMenuEnabled
          />
        ))}
      </div>
    </FollowStatusFeed>
  ),
  interact: settle
})
