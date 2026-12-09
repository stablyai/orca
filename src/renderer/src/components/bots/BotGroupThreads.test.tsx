// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as BotGroupCatalogModule from '@/lib/bot-group-catalog'
import { openBotGroup, openBotGroupRoom } from '@/lib/bot-group-catalog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../shared/agent-session/view/structured-agent-session-projection'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup, BotGroupThread } from '../../../../shared/bots/bot-group'
import { getBotGroupThreadsKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { toast } from 'sonner'
import { BotGroupRow } from './BotGroupRow'

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn()
  }
}))

vi.mock('@/lib/bot-group-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof BotGroupCatalogModule>()
  return {
    ...actual,
    openBotGroup: vi.fn(async () => {}),
    openBotGroupRoom: vi.fn(async () => true)
  }
})

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 10, 10, 0, 0)

function makeBot(id: string, name: string): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    createdAt: NOW - 10 * DAY,
    updatedAt: NOW - 10 * DAY
  }
}

const pmBot = makeBot('pm', 'PM')
const qaBot = makeBot('qa', 'QA')

function makeThread(id: string, overrides: Partial<BotGroupThread> = {}): BotGroupThread {
  return {
    id,
    title: `Thread ${id}`,
    members: [{ botId: pmBot.id, sessionId: `sess-${id}-pm` }],
    createdAt: NOW - 30 * MIN,
    ...overrides
  }
}

function makeGroup(overrides: Partial<BotGroup> = {}): BotGroup {
  const id = overrides.id ?? 'grp-launch'
  return {
    id,
    name: 'Launch Crew',
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    replyMode: { kind: 'all' },
    members: [
      { botId: pmBot.id, sessionId: `sess-${id}-main-pm` },
      { botId: qaBot.id, sessionId: `sess-${id}-main-qa` }
    ],
    createdAt: NOW - 5 * DAY,
    revision: 1,
    latest: {
      at: NOW - 8 * MIN,
      authorName: pmBot.name,
      text: 'The beta package is complete and ready for review.'
    },
    threads: [],
    ...overrides
  }
}

function makeAgentStatus(
  sessionId: string,
  worktreeId: string,
  state: AgentStatusEntry['state']
): [string, AgentStatusEntry] {
  const paneKey = chatPaneKey(sessionId)
  return [
    paneKey,
    {
      paneKey,
      worktreeId,
      agentType: 'claude',
      state,
      prompt: '',
      updatedAt: NOW - 5_000,
      stateStartedAt: NOW - 5_000,
      stateHistory: []
    }
  ]
}

function setFrontRoom(group: BotGroup, roomId: string, tabId = `tab-${roomId}`): void {
  const workspaceId = folderWorkspaceKey(group.folderWorkspaceId)
  const groupId = `tg-${group.id}`
  useAppStore.setState({
    activeView: 'terminal',
    activeWorkspaceKey: workspaceId,
    activeWorktreeId: workspaceId,
    activeGroupIdByWorktree: {
      ...useAppStore.getState().activeGroupIdByWorktree,
      [workspaceId]: groupId
    },
    groupsByWorktree: {
      ...useAppStore.getState().groupsByWorktree,
      [workspaceId]: [
        { id: groupId, worktreeId: workspaceId, activeTabId: tabId, tabOrder: [tabId] }
      ]
    },
    unifiedTabsByWorktree: {
      ...useAppStore.getState().unifiedTabsByWorktree,
      [workspaceId]: [
        {
          id: tabId,
          groupId,
          worktreeId: workspaceId,
          contentType: 'room',
          entityId: roomId,
          executionHostId: group.hostId,
          label: roomId === group.id ? group.name : roomId,
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: NOW - HOUR
        }
      ]
    }
  })
}

function renderWithProviders(ui: React.ReactElement) {
  return render(
    <ConfirmationDialogProvider>
      <TooltipProvider>{ui}</TooltipProvider>
    </ConfirmationDialogProvider>
  )
}

function renderGroupRow(
  group: BotGroup,
  options: {
    isActive?: boolean
    isUnread?: boolean
    onOpen?: () => void
  } = {}
) {
  const home = makeFolderWorkspace({
    id: group.folderWorkspaceId,
    name: group.name,
    folderPath: `/bots/${group.id}`,
    isUnread: options.isUnread ?? false
  })
  return renderWithProviders(
    <BotGroupRow
      group={group}
      home={home}
      members={[pmBot, qaBot]}
      isActive={options.isActive ?? false}
      onOpen={options.onOpen ?? vi.fn()}
      onManageMembers={vi.fn()}
      onDelete={vi.fn()}
    />
  )
}

function roomButtons(): HTMLButtonElement[] {
  return [...document.querySelectorAll<HTMLButtonElement>('[data-bot-group-room]')]
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  vi.mocked(openBotGroup).mockReset().mockResolvedValue(undefined)
  vi.mocked(openBotGroupRoom).mockReset().mockResolvedValue(true)
  vi.mocked(toast.error).mockReset()
  Reflect.set(window, 'api', {
    ui: { set: vi.fn(async () => {}) },
    runtime: { call: () => new Promise(() => {}) }
  })
  useAppStore.setState({
    activeView: 'terminal',
    activeWorkspaceKey: null,
    activeWorktreeId: null,
    activeGroupIdByWorktree: {},
    groupsByWorktree: {},
    unifiedTabsByWorktree: {},
    collapsedGroups: new Set<string>(),
    agentStatusByPaneKey: acceptedAgentStatuses([]),
    agentStatusEpoch: 1,
    unreadTerminalTabs: {},
    unreadAgentCompletionPanes: {},
    groupBy: 'repo'
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'api')
})

describe('BotGroupThreads and BotGroupRow (C-01..C-13)', () => {
  it('C-01: renders fold toggle, expanded list by default, Main first then threads newest-first, and highlights active Main', () => {
    const group = makeGroup({
      roomLatestAt: {
        '': NOW - 8 * MIN,
        t1: NOW - 2 * MIN,
        t2: NOW - 20 * MIN
      },
      threads: [
        makeThread('t2', { title: 'Onboarding copy review', createdAt: NOW - HOUR }),
        makeThread('t1', { title: 'Search filter edge cases', createdAt: NOW - 2 * HOUR })
      ]
    })
    setFrontRoom(group, group.id)

    renderGroupRow(group, { isActive: true })

    const toggle = screen.getByRole('button', { name: 'Hide threads in Launch Crew' })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')

    const rows = roomButtons()
    expect(rows.map((row) => row.dataset.botGroupRoom)).toEqual([group.id, 't1', 't2'])
    expect(rows[0]!.textContent).toContain('Main')
    expect(rows[0]!.getAttribute('aria-current')).toBe('true')
    expect(rows[0]!.className).toContain('bg-sidebar-accent')
    expect(rows[0]!.querySelector('.font-semibold')?.textContent).toBe('Main')
    expect(rows[1]!.getAttribute('aria-current')).toBeNull()
    expect(rows[2]!.getAttribute('aria-current')).toBeNull()
  })

  it('C-02: omits fold toggle and list when group has no threads, reserving a matching width spacer', () => {
    const emptyGroup = makeGroup({ id: 'grp-empty', name: 'Empty Crew', threads: [] })
    const threadedGroup = makeGroup({
      id: 'grp-threaded',
      name: 'Threaded Crew',
      threads: [makeThread('t1', { title: 'Release notes' })]
    })

    const { container } = renderWithProviders(
      <>
        <BotGroupRow
          group={emptyGroup}
          home={makeFolderWorkspace({
            id: emptyGroup.folderWorkspaceId,
            folderPath: '/bots/empty'
          })}
          members={[pmBot, qaBot]}
          isActive={false}
          onOpen={vi.fn()}
          onManageMembers={vi.fn()}
          onDelete={vi.fn()}
        />
        <BotGroupRow
          group={threadedGroup}
          home={makeFolderWorkspace({
            id: threadedGroup.folderWorkspaceId,
            folderPath: '/bots/threaded'
          })}
          members={[pmBot, qaBot]}
          isActive={false}
          onOpen={vi.fn()}
          onManageMembers={vi.fn()}
          onDelete={vi.fn()}
        />
      </>
    )

    expect(screen.queryByRole('button', { name: /Empty Crew/i })).toBeNull()
    expect(container.querySelector('[data-bot-group-threads="grp-empty"]')).toBeNull()

    const spacer = container.querySelector<HTMLElement>('[data-bot-row-fold-spacer]')
    const toggle = screen.getByRole('button', { name: 'Hide threads in Threaded Crew' })
    expect(spacer).not.toBeNull()
    expect(spacer!.className).toContain('min-w-10')
    expect(toggle.className).toContain('min-w-10')
    expect(spacer!.className).toContain('can-hover:pointer-fine:@max-[15rem]/bot-row:min-w-6')
    expect(toggle.className).toContain('can-hover:pointer-fine:@max-[15rem]/bot-row:min-w-6')
  })

  it('C-03: highlights only the active thread when a thread is in foreground', () => {
    const group = makeGroup({
      roomLatestAt: { '': NOW - 8 * MIN, t1: NOW - 2 * MIN, t2: NOW - 5 * MIN },
      threads: [
        makeThread('t1', { title: 'Search filter edge cases' }),
        makeThread('t2', { title: 'Release notes draft' })
      ]
    })
    setFrontRoom(group, 't1')

    renderGroupRow(group, { isActive: true })

    const rows = roomButtons()
    expect(rows[0]!.getAttribute('aria-current')).toBeNull()
    expect(rows[1]!.getAttribute('aria-current')).toBe('true')
    expect(rows[1]!.querySelector('.font-semibold')?.textContent).toBe('Search filter edge cases')
    expect(rows[2]!.getAttribute('aria-current')).toBeNull()
  })

  it('C-04: marks no row current and leaves card inactive when group is not in foreground', () => {
    const group = makeGroup({
      roomLatestAt: { '': NOW - 8 * MIN, t1: NOW - 2 * MIN },
      threads: [makeThread('t1', { title: 'Search filter edge cases' })]
    })
    // Another workspace is in front.
    useAppStore.setState({
      activeView: 'terminal',
      activeWorkspaceKey: folderWorkspaceKey('fw-other'),
      activeWorktreeId: folderWorkspaceKey('fw-other')
    })

    const { container } = renderGroupRow(group, { isActive: false })

    expect(container.querySelector('[data-worktree-card-active]')).toBeNull()
    for (const row of roomButtons()) {
      expect(row.getAttribute('aria-current')).toBeNull()
    }
  })

  it('C-05: folds older threads under Show N older, keeps toggle stationary, moves focus to toggle on collapse, and shows foreground 6th active thread (Q1)', () => {
    const threads: BotGroupThread[] = [
      makeThread('t1', { title: 'Active 1' }),
      makeThread('t2', { title: 'Active 2' }),
      makeThread('t3', { title: 'Active 3' }),
      makeThread('t4', { title: 'Active 4' }),
      makeThread('t5', { title: 'Active 5' }),
      makeThread('t6', { title: 'Active 6' }),
      makeThread('t7', { title: 'Active 7' }),
      makeThread('t8', { title: 'Old 1', createdAt: NOW - 2 * DAY }),
      makeThread('t9', { title: 'Old 2', createdAt: NOW - 3 * DAY }),
      makeThread('t10', { title: 'Old 3', createdAt: NOW - 4 * DAY }),
      makeThread('t11', { title: 'Old 4', createdAt: NOW - 5 * DAY })
    ]
    const group = makeGroup({
      roomLatestAt: {
        '': NOW - 8 * MIN,
        t1: NOW - 1 * MIN,
        t2: NOW - 2 * MIN,
        t3: NOW - 3 * MIN,
        t4: NOW - 4 * MIN,
        t5: NOW - 5 * MIN,
        t6: NOW - 6 * MIN,
        t7: NOW - 7 * MIN,
        t8: NOW - 2 * DAY,
        t9: NOW - 3 * DAY,
        t10: NOW - 4 * DAY,
        t11: NOW - 5 * DAY
      },
      threads
    })
    setFrontRoom(group, group.id)

    const { container, rerender } = renderGroupRow(group, { isActive: true })

    // Main + 5 active threads visible; 6 remaining in older.
    expect(roomButtons().map((row) => row.dataset.botGroupRoom)).toEqual([
      group.id,
      't1',
      't2',
      't3',
      't4',
      't5'
    ])
    const olderButton = screen.getByRole('button', { name: 'Show 6 older' })
    expect(olderButton.getAttribute('aria-expanded')).toBe('false')

    // Click to open older threads: button stays in same position before older rows.
    fireEvent.click(olderButton)
    const hideButton = screen.getByRole('button', { name: 'Hide older' })
    expect(hideButton).toBe(olderButton)
    expect(hideButton.getAttribute('aria-expanded')).toBe('true')
    const allRows = roomButtons()
    expect(allRows.map((row) => row.dataset.botGroupRoom)).toEqual([
      group.id,
      't1',
      't2',
      't3',
      't4',
      't5',
      't6',
      't7',
      't8',
      't9',
      't10',
      't11'
    ])
    const listChildren = [
      ...container.querySelector('[data-bot-group-threads] > .contents')!.children
    ]
    // Older toggle wrapper sits right after the 6 directly visible rows (Main + 5 active).
    expect(listChildren[6]!.contains(hideButton)).toBe(true)

    // Focus an older row, then collapse: focus moves to the toggle button.
    const olderRow = allRows.find((row) => row.dataset.botGroupRoom === 't8')!
    olderRow.focus()
    expect(document.activeElement).toBe(olderRow)
    fireEvent.click(hideButton)
    expect(document.activeElement).toBe(hideButton)
    expect(hideButton.textContent).toBe('Show 6 older')

    // Q1: 6th active thread in foreground displays directly (6 threads visible, 5 in older).
    setFrontRoom(group, 't6')
    rerender(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotGroupRow
            group={group}
            home={makeFolderWorkspace({ id: group.folderWorkspaceId, folderPath: '/bots/launch' })}
            members={[pmBot, qaBot]}
            isActive={true}
            onOpen={vi.fn()}
            onManageMembers={vi.fn()}
            onDelete={vi.fn()}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    expect(roomButtons().map((row) => row.dataset.botGroupRoom)).toEqual([
      group.id,
      't1',
      't2',
      't3',
      't4',
      't5',
      't6'
    ])
    expect(screen.getByRole('button', { name: 'Show 5 older' })).not.toBeNull()
  })

  it('C-06: toggles fold state in collapsedGroups, persists across remount, and isolates other groups', () => {
    const groupG = makeGroup({
      id: 'grp-g',
      name: 'Group G',
      threads: [makeThread('t1', { title: 'G Thread' })]
    })
    const groupH = makeGroup({
      id: 'grp-h',
      name: 'Group H',
      threads: [makeThread('h1', { title: 'H Thread' })]
    })

    const { unmount } = renderWithProviders(
      <>
        <BotGroupRow
          group={groupG}
          home={makeFolderWorkspace({ id: groupG.folderWorkspaceId, folderPath: '/bots/g' })}
          members={[pmBot, qaBot]}
          isActive={false}
          onOpen={vi.fn()}
          onManageMembers={vi.fn()}
          onDelete={vi.fn()}
        />
        <BotGroupRow
          group={groupH}
          home={makeFolderWorkspace({ id: groupH.folderWorkspaceId, folderPath: '/bots/h' })}
          members={[pmBot, qaBot]}
          isActive={false}
          onOpen={vi.fn()}
          onManageMembers={vi.fn()}
          onDelete={vi.fn()}
        />
      </>
    )

    const toggleG = screen.getByRole('button', { name: 'Hide threads in Group G' })
    fireEvent.click(toggleG)

    expect(useAppStore.getState().collapsedGroups.has(getBotGroupThreadsKey('grp-g'))).toBe(true)
    expect(useAppStore.getState().collapsedGroups.has(getBotGroupThreadsKey('grp-h'))).toBe(false)
    expect(toggleG.getAttribute('aria-label')).toBe('Show threads in Group G')
    expect(toggleG.getAttribute('aria-expanded')).toBe('false')
    expect(toggleG.querySelector('svg')!.getAttribute('class')).toContain('-rotate-90')
    expect(document.querySelector('[data-bot-group-threads="grp-g"]')).toBeNull()
    expect(document.querySelector('[data-bot-group-threads="grp-h"]')).not.toBeNull()

    // Unmount and remount: G remains collapsed, H remains expanded.
    unmount()
    renderWithProviders(
      <>
        <BotGroupRow
          group={groupG}
          home={makeFolderWorkspace({ id: groupG.folderWorkspaceId, folderPath: '/bots/g' })}
          members={[pmBot, qaBot]}
          isActive={false}
          onOpen={vi.fn()}
          onManageMembers={vi.fn()}
          onDelete={vi.fn()}
        />
        <BotGroupRow
          group={groupH}
          home={makeFolderWorkspace({ id: groupH.folderWorkspaceId, folderPath: '/bots/h' })}
          members={[pmBot, qaBot]}
          isActive={false}
          onOpen={vi.fn()}
          onManageMembers={vi.fn()}
          onDelete={vi.fn()}
        />
      </>
    )
    expect(screen.getByRole('button', { name: 'Show threads in Group G' })).not.toBeNull()
    expect(document.querySelector('[data-bot-group-threads="grp-g"]')).toBeNull()
    expect(document.querySelector('[data-bot-group-threads="grp-h"]')).not.toBeNull()
  })

  it('C-07: clicking the group card calls openBotGroup without changing fold state (expanded or collapsed)', () => {
    const group = makeGroup({
      threads: [makeThread('t1', { title: 'Thread 1' })]
    })
    const { container } = renderGroupRow(group)
    const card = container.querySelector<HTMLElement>('[data-worktree-card-surface="true"]')!

    // Expanded: click card -> openBotGroup called, stays expanded.
    fireEvent.click(card)
    expect(openBotGroup).toHaveBeenCalledTimes(1)
    expect(openBotGroup).toHaveBeenCalledWith(group)
    expect(useAppStore.getState().collapsedGroups.has(getBotGroupThreadsKey(group.id))).toBe(false)

    // Collapse via toggle, then click card -> stays collapsed.
    fireEvent.click(screen.getByRole('button', { name: 'Hide threads in Launch Crew' }))
    expect(useAppStore.getState().collapsedGroups.has(getBotGroupThreadsKey(group.id))).toBe(true)

    fireEvent.click(card)
    expect(openBotGroup).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().collapsedGroups.has(getBotGroupThreadsKey(group.id))).toBe(true)
  })

  it('C-08: clicking a thread row or Main row opens that exact room without changing fold state', () => {
    const group = makeGroup({
      threads: [makeThread('t1', { title: 'Search filter edge cases' })]
    })
    renderGroupRow(group)

    const [mainRow, threadRow] = roomButtons()
    fireEvent.click(threadRow!)
    expect(openBotGroupRoom).toHaveBeenCalledWith(group, 't1', 'Search filter edge cases')

    fireEvent.click(mainRow!)
    expect(openBotGroupRoom).toHaveBeenCalledWith(group, group.id, group.name)
    expect(useAppStore.getState().collapsedGroups.has(getBotGroupThreadsKey(group.id))).toBe(false)
  })

  it('C-09: clicking the currently active room row flashes its room overlay pane, while clicking an inactive row does not', () => {
    const group = makeGroup({
      threads: [makeThread('t1', { title: 'Active thread' })]
    })
    setFrontRoom(group, 't1', 'room-tab-t1')

    const overlayHost = document.createElement('div')
    overlayHost.setAttribute('data-room-overlay-tab-id', 'room-tab-t1')
    const paneCard = document.createElement('div')
    paneCard.setAttribute('data-pane-card', '')
    overlayHost.appendChild(paneCard)
    document.body.appendChild(overlayHost)

    renderGroupRow(group, { isActive: true })
    const [mainRow, threadRow] = roomButtons()

    // Non-current Main row does not flash.
    fireEvent.click(mainRow!)
    expect(paneCard.classList.contains('pane-focus-rim-flash')).toBe(false)

    // Current thread row flashes the room overlay pane card.
    fireEvent.click(threadRow!)
    expect(paneCard.classList.contains('pane-focus-rim-flash')).toBe(true)
  })

  it('C-10: renders status slots with permission > working > unread > idle priority for threads and Main (Q2)', () => {
    const group = makeGroup({
      roomLatestAt: {
        '': NOW - 8 * MIN,
        tPerm: NOW - 1 * MIN,
        tWork: NOW - 2 * MIN,
        tUnread: NOW - 3 * MIN,
        tIdle: NOW - 4 * MIN
      },
      threads: [
        makeThread('tPerm', {
          title: 'All three active',
          members: [
            { botId: pmBot.id, sessionId: 'sess-perm-1' },
            { botId: qaBot.id, sessionId: 'sess-perm-2' }
          ]
        }),
        makeThread('tWork', {
          title: 'Working thread',
          members: [{ botId: pmBot.id, sessionId: 'sess-work-1' }]
        }),
        makeThread('tUnread', {
          title: 'Unread thread',
          members: [{ botId: pmBot.id, sessionId: 'sess-unread-1' }]
        }),
        makeThread('tIdle', {
          title: 'Idle thread',
          members: [{ botId: pmBot.id, sessionId: 'sess-idle-1' }]
        })
      ]
    })
    const homeKey = folderWorkspaceKey(group.folderWorkspaceId)
    useAppStore.setState({
      agentStatusByPaneKey: acceptedAgentStatuses([
        makeAgentStatus('sess-perm-1', homeKey, 'blocked'),
        makeAgentStatus('sess-perm-2', homeKey, 'working'),
        makeAgentStatus('sess-work-1', homeKey, 'working')
      ]),
      agentStatusEpoch: 2,
      unreadTerminalTabs: {
        [structuredAgentSessionTabId('sess-perm-1')]: true,
        [structuredAgentSessionTabId('sess-unread-1')]: true
      }
    })

    renderGroupRow(group)
    const byRoom = new Map(roomButtons().map((row) => [row.dataset.botGroupRoom!, row]))

    // Main idle shows '#'.
    const mainSlot = byRoom.get(group.id)!.querySelector('[data-room-status]')!
    expect(mainSlot.getAttribute('data-room-status')).toBe('idle')
    expect(mainSlot.textContent).toBe('#')

    // Permission beats working + unread: shows bg-agent-question dot, no spinner, no blue dot.
    const permSlot = byRoom.get('tPerm')!.querySelector('[data-room-status]')!
    expect(permSlot.getAttribute('data-room-status')).toBe('permission')
    expect(permSlot.querySelector('.bg-agent-question')).not.toBeNull()
    expect(permSlot.querySelector('[data-agent-spinner]')).toBeNull()
    expect(permSlot.querySelector('.bg-unread')).toBeNull()

    // Working shows spinner, no blue dot.
    const workSlot = byRoom.get('tWork')!.querySelector('[data-room-status]')!
    expect(workSlot.getAttribute('data-room-status')).toBe('working')
    expect(workSlot.querySelector('[data-agent-spinner]')).not.toBeNull()
    expect(workSlot.querySelector('.bg-unread')).toBeNull()

    // Unread shows blue dot and bold title.
    const unreadRow = byRoom.get('tUnread')!
    const unreadSlot = unreadRow.querySelector('[data-room-status]')!
    expect(unreadSlot.getAttribute('data-room-status')).toBe('unread')
    expect(unreadSlot.querySelector('.bg-unread')).not.toBeNull()
    expect(unreadRow.querySelector('.font-semibold')?.textContent).toBe('Unread thread')

    // Idle thread has empty slot.
    const idleSlot = byRoom.get('tIdle')!.querySelector('[data-room-status]')!
    expect(idleSlot.getAttribute('data-room-status')).toBe('idle')
    expect(idleSlot.textContent).toBe('')
    expect(idleSlot.children.length).toBe(0)

    // Q2: Main shows working/permission/unread when active instead of '#', returning to '#' when idle.
    act(() => {
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([
          makeAgentStatus(`sess-${group.id}-main-pm`, homeKey, 'working')
        ]),
        agentStatusEpoch: 3
      })
    })
    const mainWorkingSlot = document.querySelector(
      `[data-bot-group-room="${group.id}"] [data-room-status]`
    )!
    expect(mainWorkingSlot.getAttribute('data-room-status')).toBe('working')
    expect(mainWorkingSlot.querySelector('[data-agent-spinner]')).not.toBeNull()
    expect(mainWorkingSlot.textContent).toBe('')

    act(() => {
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([
          makeAgentStatus(`sess-${group.id}-main-pm`, homeKey, 'blocked')
        ]),
        agentStatusEpoch: 4
      })
    })
    const mainPermSlot = document.querySelector(
      `[data-bot-group-room="${group.id}"] [data-room-status]`
    )!
    expect(mainPermSlot.getAttribute('data-room-status')).toBe('permission')
    expect(mainPermSlot.querySelector('.bg-agent-question')).not.toBeNull()

    act(() => {
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([]),
        agentStatusEpoch: 5,
        unreadTerminalTabs: {
          [structuredAgentSessionTabId(`sess-${group.id}-main-pm`)]: true
        }
      })
    })
    const mainUnreadRow = document.querySelector(`[data-bot-group-room="${group.id}"]`)!
    expect(mainUnreadRow.querySelector('.bg-unread')).not.toBeNull()
    expect(mainUnreadRow.querySelector('.font-semibold')?.textContent).toBe('Main')
  })

  it('C-11: clears thread blue dot and bold when unread is auto-acknowledged while keeping card unread independent', () => {
    const group = makeGroup({
      threads: [
        makeThread('t1', {
          title: 'Unread thread',
          members: [{ botId: pmBot.id, sessionId: 'sess-ack' }]
        })
      ]
    })
    useAppStore.setState({
      unreadTerminalTabs: {
        [structuredAgentSessionTabId('sess-ack')]: true
      }
    })

    renderGroupRow(group, { isUnread: true })
    const threadRow = roomButtons().find((row) => row.dataset.botGroupRoom === 't1')!
    expect(threadRow.querySelector('.bg-unread')).not.toBeNull()
    expect(threadRow.querySelector('.font-semibold')?.textContent).toBe('Unread thread')

    act(() => {
      useAppStore.setState({ unreadTerminalTabs: {} })
    })

    expect(threadRow.querySelector('.bg-unread')).toBeNull()
    expect(threadRow.querySelector('.font-semibold')).toBeNull()
  })

  it('C-12 & C-13: truncates long titles with full tooltip and time column, and labels unnamed threads as New thread', () => {
    const longTitle =
      'Search filter edge cases when the query has quotes, emoji, and a trailing space'
    const group = makeGroup({
      roomLatestAt: { '': NOW - 8 * MIN, tLong: NOW - 2 * MIN, tUnnamed: NOW - 5 * MIN },
      threads: [
        makeThread('tLong', { title: longTitle }),
        makeThread('tUnnamed', { title: undefined })
      ]
    })

    renderGroupRow(group)
    const byRoom = new Map(roomButtons().map((row) => [row.dataset.botGroupRoom!, row]))

    const longRow = byRoom.get('tLong')!
    expect(longRow.getAttribute('title')).toBe(longTitle)
    const titleSpan = longRow.querySelector('span.truncate')!
    expect(titleSpan.textContent).toBe(longTitle)
    expect(longRow.textContent).toContain('2m')

    const unnamedRow = byRoom.get('tUnnamed')!
    expect(unnamedRow.textContent).toContain('New thread')
    expect(unnamedRow.getAttribute('title')).toBe('New thread')
  })
})
