// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import type { AgentSessionStatusSummary } from '../../../../../../shared/agent-session/agent-session-wire'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { toAppSshPtyId } from '../../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useWorktreeCardDetailsHoverControl } from '../details/worktree-card-details-hover-state'
import WorktreeContextMenu from '../../workspace-actions/context-menu/WorktreeContextMenu'
import { HoverCardBody } from './HoverCardBody'

const mocks = vi.hoisted(() => ({
  /** What each host's feed says about its chats. */
  feeds: new Map<string, Map<string, unknown>>()
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', async (original) => ({
  ...(await original<object>()),
  getStructuredAgentSessionStatusFeed: (target: RuntimeClientTarget) => ({
    activate: () => () => {},
    subscribe: () => () => {},
    subscribeSession: () => () => {},
    subscribeClosedChats: () => () => {},
    getClosedChats: () => NO_CLOSED_CHATS,
    followPassively: () => () => {},
    whenAnswered: () => Promise.resolve(),
    getSnapshot: () =>
      mocks.feeds.get(target.kind === 'local' ? 'local' : target.environmentId) ?? NO_CHATS,
    getNamingSnapshot: () => new Map(),
    getNamingRevision: () => 0,
    getNamingActive: () => null,
    getAssociationRevision: () => 0,
    getSessionSleepState: () => undefined,
    getSessionObservation: () => 'live'
  })
}))

const NO_CHATS = new Map()
const NO_CLOSED_CHATS: [] = []
const WORKSPACE = `${TEST_REPO.id}::/sample`
const NOW = Date.UTC(2026, 0, 5)
const LEAF = '00000000-0000-4000-8000-000000000001'
const CHAT = '11111111-1111-4111-8111-111111111111'

// The menu loads on the first right-click; a cold import must not count against the wait.
beforeAll(async () => {
  await import('../../workspace-actions/context-menu/WorktreeContextMenuPopup')
})
beforeEach(() => {
  vi.setSystemTime(NOW)
})
afterEach(() => {
  vi.useRealTimers()
  cleanup()
  mocks.feeds.clear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function status(paneKey: string, entry: Partial<AgentStatusEntry>): [string, AgentStatusEntry] {
  return [
    paneKey,
    {
      paneKey,
      worktreeId: WORKSPACE,
      agentType: 'claude',
      state: 'working',
      prompt: 'Draft a checklist',
      updatedAt: NOW,
      stateStartedAt: NOW,
      stateHistory: [],
      ...entry
    }
  ]
}

function Card({ worktree, repo }: { worktree: Worktree; repo: Repo }): React.JSX.Element {
  return (
    <TooltipProvider>
      <HoverCardBody
        workspace={worktree}
        repo={repo}
        workspaceTitle="Sample"
        issue={null}
        linearIssue={null}
        review={null}
        comment={null}
        showAttachmentCollection={false}
        detailsHoverControl={useWorktreeCardDetailsHoverControl()}
        onOpenLink={() => {}}
      />
    </TooltipProvider>
  )
}

/** One terminal agent per `[tab, pty id, status]`. */
function seedTerminals(
  repo: Repo,
  worktrees: Worktree[],
  agents: [string, string, Partial<AgentStatusEntry>][]
): void {
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: worktrees },
    tabsByWorktree: {
      [WORKSPACE]: agents.map(([id, ptyId]) => makeTab({ id, ptyId, worktreeId: WORKSPACE }))
    },
    ptyIdsByTabId: Object.fromEntries(agents.map(([id, ptyId]) => [id, [ptyId]])),
    terminalLayoutsByTabId: Object.fromEntries(
      agents.map(([id, ptyId]) => [
        id,
        {
          root: { type: 'leaf' as const, leafId: LEAF },
          activeLeafId: LEAF,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF]: ptyId }
        }
      ])
    ),
    agentStatusByPaneKey: acceptedAgentStatuses(
      agents.map(([id, , entry]) => status(`${id}:${LEAF}`, entry))
    )
  })
}

const agentLines = (): string[] =>
  [...document.querySelectorAll('[data-workspace-agent-row]')].map((row) => row.textContent ?? '')

/** The workspace, its host and the terminal that are on screen. */
const opened = (): unknown[] => {
  const state = useAppStore.getState()
  return [state.activeWorktreeId, state.activeWorkspaceExecutionHostId, state.activeTabId]
}

it.each([
  {
    name: 'an SSH project whose workspace names no host',
    repo: { ...TEST_REPO, connectionId: 'box' },
    hostId: undefined,
    pty: toAppSshPtyId('box', 'pty')
  },
  {
    name: 'a WSL host whose name is not encoded',
    repo: TEST_REPO,
    hostId: 'runtime:wsl:Ubuntu' as const,
    pty: 'remote:wsl:Ubuntu@@pty'
  }
])('shows and opens the agents of $name', ({ repo, hostId, pty }) => {
  const worktree = makeWorktree({ id: WORKSPACE, repoId: repo.id, hostId })
  seedTerminals(repo, [worktree], [['far', pty, { toolName: 'Edit', toolInput: 'src/a.ts' }]])
  render(<Card worktree={worktree} repo={repo} />)

  fireEvent.click(screen.getByRole('button', { name: /src\/a\.ts/ }))
  expect(opened()).toEqual([WORKSPACE, hostId ?? null, 'far'])
})

it.each([
  { name: 'its tab names', tabHost: 'local' as const, repo: TEST_REPO, feed: 'local' },
  {
    name: 'only its project names',
    tabHost: undefined,
    repo: { ...TEST_REPO, executionHostId: 'runtime:server' as const },
    feed: 'server'
  }
])('says what a chat asks for on the host $name', ({ tabHost, repo, feed }) => {
  const chat: Tab = {
    id: 'chat',
    entityId: CHAT,
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    worktreeId: WORKSPACE,
    groupId: 'group',
    executionHostId: tabHost,
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const worktree = makeWorktree({ id: WORKSPACE, repoId: TEST_REPO.id })
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree] },
    unifiedTabsByWorktree: { [WORKSPACE]: [chat] },
    agentStatusByPaneKey: acceptedAgentStatuses([
      status(chatPaneKey(CHAT), { state: 'blocked', lastAssistantMessage: 'I read the file.' })
    ])
  })
  const summary: Partial<AgentSessionStatusSummary> = {
    awaitsApproval: { tool: 'Bash', input: 'pnpm build' }
  }
  // Another host can hold a chat of the same name.
  mocks.feeds.set('local', new Map([[CHAT, { awaitsApproval: { tool: 'Write', input: 'other' } }]]))
  mocks.feeds.set(feed, new Map([[CHAT, summary]]))
  render(<Card worktree={worktree} repo={repo} />)

  expect(agentLines()).toEqual([expect.stringContaining('Allow Bash? pnpm build')])
})

it('offers every agent as a recipient while a note is being sent, and opens none', () => {
  const worktree = makeWorktree({ id: WORKSPACE, repoId: TEST_REPO.id })
  seedTerminals(
    TEST_REPO,
    [worktree],
    [
      ['busy', 'pty-1', { state: 'working' }],
      ['asks', 'pty-2', { state: 'waiting' }]
    ]
  )
  const send = vi.fn(async () => true)
  useAppStore.setState({ sendPromptToSidebarAgentTarget: send })
  useAppStore.getState().openAgentSendPopoverTargetMode({
    id: 'notes',
    worktreeId: WORKSPACE,
    source: 'diff-notes',
    prompt: 'Review notes',
    label: 'Notes',
    launchSource: 'notes_send'
  })
  render(<Card worktree={worktree} repo={TEST_REPO} />)

  const targets = [...document.querySelectorAll('[data-agent-send-target]')]
  expect(targets.map((row) => row.getAttribute('data-agent-send-target')).toSorted()).toEqual([
    'disabled',
    'eligible'
  ])
  fireEvent.click(document.querySelector('[data-agent-send-target="eligible"]')!)
  expect(send).toHaveBeenCalledWith(`busy:${LEAF}`)
  expect(opened()).toEqual([null, null, null])
})

it('keeps the agents of two paired servers apart, and shows neither what only their shared SSH host proves', () => {
  const [one, two] = ['one', 'two'].map((environment) =>
    makeWorktree({
      id: WORKSPACE,
      repoId: TEST_REPO.id,
      hostId: 'ssh:box',
      runtimeOwnerEnvironmentId: environment
    })
  )
  seedTerminals(
    TEST_REPO,
    [one, two],
    [
      ['a', 'remote:one@@pty', { toolName: 'Edit', toolInput: 'one.ts' }],
      ['b', 'remote:two@@pty', { toolName: 'Edit', toolInput: 'two.ts' }],
      ['c', toAppSshPtyId('box', 'pty'), { toolName: 'Edit', toolInput: 'either.ts' }]
    ]
  )
  render(<Card worktree={two} repo={TEST_REPO} />)
  expect(agentLines()).toEqual([expect.stringContaining('two.ts')])
})

it('keeps the agents of this computer off the card of a paired one, and the other way around', () => {
  const here = makeWorktree({ id: WORKSPACE, repoId: TEST_REPO.id })
  const there = { ...here, runtimeOwnerEnvironmentId: 'server' }
  seedTerminals(
    TEST_REPO,
    [here, there],
    [
      ['a', 'pty-1', { toolName: 'Edit', toolInput: 'here.ts' }],
      ['b', 'remote:server@@pty', { toolName: 'Edit', toolInput: 'there.ts' }]
    ]
  )
  render(<Card worktree={there} repo={TEST_REPO} />)
  expect(agentLines()).toEqual([expect.stringContaining('there.ts')])
  cleanup()
  render(<Card worktree={here} repo={TEST_REPO} />)
  expect(agentLines()).toEqual([expect.stringContaining('here.ts')])
})

it('dismisses a stuck agent from the right-click menu of its line', async () => {
  const worktree = makeWorktree({ id: WORKSPACE, repoId: TEST_REPO.id })
  seedTerminals(TEST_REPO, [worktree], [['stuck', 'pty-1', { state: 'working' }]])
  render(
    <TooltipProvider>
      <WorktreeContextMenu worktree={worktree}>
        <Card worktree={worktree} repo={TEST_REPO} />
      </WorktreeContextMenu>
    </TooltipProvider>
  )
  fireEvent.contextMenu(document.querySelector('[data-workspace-agent-row]')!)
  const item = await screen.findByRole('menuitem', { name: 'Dismiss agent' })
  fireEvent.pointerDown(item, { button: 0 })
  fireEvent.click(item)
  await waitFor(() => expect(agentLines()).toEqual([]))
})

it('leaves out an agent that asks in the same folder workspace on another computer', () => {
  const folder = 'folder:shared'
  const here = makeWorktree({ id: folder, repoId: '', hostId: 'local' })
  const there = 'remote:server@@pty'
  useAppStore.setState({
    tabsByWorktree: { [folder]: [makeTab({ id: 'far', ptyId: there, worktreeId: folder })] },
    ptyIdsByTabId: { far: [there] },
    agentStatusByPaneKey: acceptedAgentStatuses([
      status(`far:${LEAF}`, { state: 'waiting', worktreeId: folder })
    ])
  })
  const { container } = render(<Card worktree={here} repo={TEST_REPO} />)
  expect(container.textContent).not.toContain('Needs you')
})
