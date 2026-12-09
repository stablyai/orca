// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as BotGroupCatalogModule from '@/lib/bot-group-catalog'
import {
  BotGroupRoomUnavailableError,
  openBotGroup,
  openBotGroupRoom
} from '@/lib/bot-group-catalog'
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
import {
  getBotGroupThreadsKey,
  getLineageGroupKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { toast } from 'sonner'
import { BotGroupRow } from './BotGroupRow'
import { BotRow } from './BotRow'
import { setBotSidebarChildren } from './bot-sidebar-child-presence'
import { useBotCollapseAll, type BotCollapseAll } from './use-bot-collapse-all'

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
  options: { isActive?: boolean; isUnread?: boolean; onOpen?: () => void } = {}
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

type LocaleCatalog = {
  bots?: { groups?: Record<string, unknown> }
}

function readLocaleCatalog(filePath: string): LocaleCatalog {
  const parsed: LocaleCatalog = JSON.parse(readFileSync(filePath, 'utf8'))
  return parsed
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

describe('BotGroupThreads and BotGroupRow (C-14..C-21)', () => {
  it('C-14: updates on new thread, rename, working change, and holds reorder while pointer or focus is inside', async () => {
    const initialGroup = makeGroup({
      roomLatestAt: { '': NOW - 8 * MIN, t1: NOW - 2 * MIN, t2: NOW - 10 * MIN },
      threads: [
        makeThread('t1', {
          title: 'First thread',
          members: [{ botId: pmBot.id, sessionId: 'sess-t1' }]
        }),
        makeThread('t2', {
          title: 'Second thread',
          members: [{ botId: pmBot.id, sessionId: 'sess-t2' }]
        })
      ]
    })
    const home = makeFolderWorkspace({
      id: initialGroup.folderWorkspaceId,
      folderPath: '/bots/launch'
    })

    const { rerender } = renderWithProviders(
      <BotGroupRow
        group={initialGroup}
        home={home}
        members={[pmBot, qaBot]}
        isActive={false}
        onOpen={vi.fn()}
        onManageMembers={vi.fn()}
        onDelete={vi.fn()}
      />
    )
    expect(roomButtons().map((row) => row.dataset.botGroupRoom)).toEqual([
      initialGroup.id,
      't1',
      't2'
    ])

    // Pointer enters the thread list -> holds order while t2 overtakes t1 and gets renamed.
    const t1Row = roomButtons().find((row) => row.dataset.botGroupRoom === 't1')!
    fireEvent.pointerEnter(t1Row)

    const updatedGroup = makeGroup({
      roomLatestAt: { '': NOW - 8 * MIN, t1: NOW - 2 * MIN, t2: NOW - 10_000, t3: NOW - 30 * MIN },
      threads: [
        makeThread('t1', {
          title: 'First thread',
          members: [{ botId: pmBot.id, sessionId: 'sess-t1' }]
        }),
        makeThread('t2', {
          title: 'Renamed second',
          members: [{ botId: pmBot.id, sessionId: 'sess-t2' }]
        }),
        makeThread('t3', {
          title: 'Brand new thread',
          members: [{ botId: pmBot.id, sessionId: 'sess-t3' }]
        })
      ]
    })
    rerender(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotGroupRow
            group={updatedGroup}
            home={home}
            members={[pmBot, qaBot]}
            isActive={false}
            onOpen={vi.fn()}
            onManageMembers={vi.fn()}
            onDelete={vi.fn()}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )

    // Order of existing rows stays [Main, t1, t2] while held, and rename + new thread show immediately.
    expect(roomButtons().map((row) => row.dataset.botGroupRoom)).toEqual([
      updatedGroup.id,
      't1',
      't2',
      't3'
    ])
    expect(roomButtons().find((row) => row.dataset.botGroupRoom === 't2')!.textContent).toContain(
      'Renamed second'
    )

    // Pointer leaves -> list immediately reorders so t2 precedes t1.
    fireEvent.pointerLeave(t1Row)
    expect(roomButtons().map((row) => row.dataset.botGroupRoom)).toEqual([
      updatedGroup.id,
      't2',
      't1',
      't3'
    ])

    // Focus inside the thread list also holds reorder until focus leaves.
    const t2Row = roomButtons().find((row) => row.dataset.botGroupRoom === 't2')!
    fireEvent.focus(t2Row)
    const t3NewerGroup = makeGroup({
      ...updatedGroup,
      roomLatestAt: {
        '': NOW - 8 * MIN,
        t1: NOW - 2 * MIN,
        t2: NOW - 10_000,
        t3: NOW - 1_000
      }
    })
    rerender(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotGroupRow
            group={t3NewerGroup}
            home={home}
            members={[pmBot, qaBot]}
            isActive={false}
            onOpen={vi.fn()}
            onManageMembers={vi.fn()}
            onDelete={vi.fn()}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    expect(roomButtons().map((row) => row.dataset.botGroupRoom)).toEqual([
      t3NewerGroup.id,
      't2',
      't1',
      't3'
    ])
    fireEvent.blur(t2Row)
    await waitFor(() =>
      expect(roomButtons().map((row) => row.dataset.botGroupRoom)).toEqual([
        t3NewerGroup.id,
        't3',
        't2',
        't1'
      ])
    )

    // Working starts and ends on t2.
    const homeKey = folderWorkspaceKey(updatedGroup.folderWorkspaceId)
    act(() => {
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([
          makeAgentStatus('sess-t2', homeKey, 'working')
        ]),
        agentStatusEpoch: 10
      })
    })
    expect(document.querySelector('[data-bot-group-room="t2"] [data-agent-spinner]')).not.toBeNull()

    act(() => {
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([]),
        agentStatusEpoch: 11
      })
    })
    expect(document.querySelector('[data-bot-group-room="t2"] [data-agent-spinner]')).toBeNull()
  })

  it('C-15: supports keyboard Enter/Space activation, focusable buttons, and accessible names with title, status, and time', () => {
    const group = makeGroup({
      roomLatestAt: { '': NOW - 8 * MIN, t1: NOW - 2 * MIN, t2: NOW - 2 * DAY },
      threads: [
        makeThread('t1', {
          title: 'Search filter edge cases',
          members: [{ botId: pmBot.id, sessionId: 'sess-kbd-1' }]
        }),
        makeThread('t2', { title: 'Old export thread', createdAt: NOW - 2 * DAY })
      ]
    })
    useAppStore.setState({
      unreadTerminalTabs: {
        [structuredAgentSessionTabId('sess-kbd-1')]: true
      }
    })
    setFrontRoom(group, group.id)

    renderGroupRow(group, { isActive: true })

    const rows = roomButtons()
    const olderToggle = screen.getByRole('button', { name: 'Show 1 older' })
    for (const button of [...rows, olderToggle]) {
      expect(button.tagName).toBe('BUTTON')
      expect(button.tabIndex).toBe(0)
    }

    expect(rows[0]!.getAttribute('aria-label')).toBe('Main · 8m')
    expect(rows[0]!.getAttribute('aria-current')).toBe('true')
    expect(rows[1]!.getAttribute('aria-label')).toBe('Search filter edge cases · Unread · 2m')

    fireEvent.keyDown(rows[1]!, { key: 'Enter' })
    expect(openBotGroupRoom).toHaveBeenCalledWith(group, 't1', 'Search filter edge cases')

    fireEvent.keyDown(rows[0]!, { key: ' ' })
    expect(openBotGroupRoom).toHaveBeenCalledWith(group, group.id, group.name)
  })

  it('C-16: shows unavailable error toast on both row click and card click without changing list or fold state', async () => {
    const message = 'The home workspace for “Launch Crew” on This Mac is unavailable.'
    vi.mocked(openBotGroup).mockRejectedValue(new BotGroupRoomUnavailableError(message, false))
    vi.mocked(openBotGroupRoom).mockRejectedValue(new BotGroupRoomUnavailableError(message, false))

    const group = makeGroup({
      threads: [makeThread('t1', { title: 'Thread 1' })]
    })
    const { container } = renderGroupRow(group)
    const card = container.querySelector<HTMLElement>('[data-worktree-card-surface="true"]')!
    const threadRow = roomButtons().find((row) => row.dataset.botGroupRoom === 't1')!

    fireEvent.click(threadRow)
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message))

    fireEvent.click(card)
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2))
    expect(toast.error).toHaveBeenLastCalledWith(message)

    expect(useAppStore.getState().collapsedGroups.has(getBotGroupThreadsKey(group.id))).toBe(false)
    expect(roomButtons().map((row) => row.dataset.botGroupRoom)).toEqual([group.id, 't1'])
  })

  it('C-17: Collapse all / Expand all includes groups with threads, excludes groups without threads, and shows when only groups can fold', () => {
    setBotSidebarChildren('local/pm', { chats: true, workspaces: false, available: true })
    setBotSidebarChildren('local/qa', { chats: false, workspaces: false, available: true })

    let latest: BotCollapseAll | null = null
    function Harness({ entries }: { entries: Parameters<typeof useBotCollapseAll>[0] }): null {
      latest = useBotCollapseAll(entries, entries)
      return null
    }

    const mixedEntries = [
      { kind: 'group' as const, group: { id: 'grp-g', threads: [{ id: 't1' }] } },
      { kind: 'group' as const, group: { id: 'grp-h', threads: [{ id: 'h1' }] } },
      { kind: 'group' as const, group: { id: 'grp-e', threads: [] } },
      { kind: 'bot' as const, id: 'local/pm', home: { id: 'fw-pm' } }
    ]

    const { rerender } = render(<Harness entries={mixedEntries} />)
    expect(latest).not.toBeNull()
    expect(latest!.allCollapsed).toBe(false)

    act(() => {
      latest!.toggle()
    })
    const collapsed = useAppStore.getState().collapsedGroups
    expect(collapsed.has(getBotGroupThreadsKey('grp-g'))).toBe(true)
    expect(collapsed.has(getBotGroupThreadsKey('grp-h'))).toBe(true)
    expect(collapsed.has(getLineageGroupKey(folderWorkspaceKey('fw-pm')))).toBe(true)
    expect(collapsed.has(getBotGroupThreadsKey('grp-e'))).toBe(false)
    expect(latest!.allCollapsed).toBe(true)

    act(() => {
      latest!.toggle()
    })
    const expanded = useAppStore.getState().collapsedGroups
    expect(expanded.has(getBotGroupThreadsKey('grp-g'))).toBe(false)
    expect(expanded.has(getBotGroupThreadsKey('grp-h'))).toBe(false)
    expect(expanded.has(getLineageGroupKey(folderWorkspaceKey('fw-pm')))).toBe(false)
    expect(latest!.allCollapsed).toBe(false)

    // Only groups have collapsible content (no foldable bots) -> button still appears.
    const groupsOnly = [
      { kind: 'group' as const, group: { id: 'grp-g', threads: [{ id: 't1' }] } },
      { kind: 'group' as const, group: { id: 'grp-e', threads: [] } },
      { kind: 'bot' as const, id: 'local/qa', home: { id: 'fw-qa' } }
    ]
    rerender(<Harness entries={groupsOnly} />)
    expect(latest).not.toBeNull()
    expect(latest!.allCollapsed).toBe(false)

    // No foldable groups or bots -> null.
    const noneFoldable = [
      { kind: 'group' as const, group: { id: 'grp-e', threads: [] } },
      { kind: 'bot' as const, id: 'local/qa', home: { id: 'fw-qa' } }
    ]
    rerender(<Harness entries={noneFoldable} />)
    expect(latest).toBeNull()
  })

  it('C-18: ships mainRow, showThreads, and hideThreads in en.json and every existing locale catalog', () => {
    const localesDir = path.resolve(process.cwd(), 'src/renderer/src/i18n/locales')
    const files = readdirSync(localesDir).filter((file) => file.endsWith('.json'))
    expect(files).toContain('en.json')
    expect(files.length).toBeGreaterThan(1)

    for (const file of files) {
      const catalog = readLocaleCatalog(path.join(localesDir, file))
      const groups = catalog.bots?.groups
      expect(typeof groups?.mainRow, `${file} missing bots.groups.mainRow`).toBe('string')
      expect(String(groups?.mainRow).trim().length, `${file} empty mainRow`).toBeGreaterThan(0)
      expect(typeof groups?.showThreads, `${file} missing bots.groups.showThreads`).toBe('string')
      expect(String(groups?.showThreads), `${file} showThreads missing {{name}}`).toContain(
        '{{name}}'
      )
      expect(typeof groups?.hideThreads, `${file} missing bots.groups.hideThreads`).toBe('string')
      expect(String(groups?.hideThreads), `${file} hideThreads missing {{name}}`).toContain(
        '{{name}}'
      )
    }
  })

  it('C-19: keeps group card line 2 showing the group latest message unchanged', () => {
    const group = makeGroup({
      latest: {
        at: NOW - 8 * MIN,
        authorName: pmBot.name,
        text: 'The beta package is complete and ready for review.'
      },
      threads: [makeThread('t1', { title: 'Unrelated thread' })]
    })

    renderGroupRow(group)
    expect(screen.getByText(/The beta package is complete and ready for review\./)).not.toBeNull()
  })

  it('C-20: preserves BotRowFoldToggle label and folded status behavior on bot cards', () => {
    const onToggle = vi.fn()
    const { rerender } = renderWithProviders(
      <BotRow
        bot={pmBot}
        home={makeFolderWorkspace({ id: pmBot.folderWorkspaceId, folderPath: '/bots/pm' })}
        isActive={false}
        onOpen={vi.fn()}
        fold={{
          folded: false,
          total: 2,
          counts: { permission: 0, working: 1, failed: 0 },
          onToggle
        }}
      />
    )
    const foldBtn = screen.getByRole('button', { name: 'Fold PM' })
    expect(foldBtn.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(foldBtn)
    expect(onToggle).toHaveBeenCalledTimes(1)

    rerender(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <BotRow
            bot={pmBot}
            home={makeFolderWorkspace({ id: pmBot.folderWorkspaceId, folderPath: '/bots/pm' })}
            isActive={false}
            onOpen={vi.fn()}
            fold={{
              folded: true,
              total: 2,
              counts: { permission: 1, working: 0, failed: 0 },
              onToggle
            }}
          />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
    const unfoldBtn = screen.getByRole('button', { name: 'Unfold PM' })
    expect(unfoldBtn.getAttribute('aria-expanded')).toBe('false')
    expect(unfoldBtn.querySelector('.text-agent-question')).not.toBeNull()
    expect(unfoldBtn.querySelector('.lucide-chevron-down')!.getAttribute('class')).toContain(
      '-rotate-90'
    )
  })

  it('C-21: expands group threads again when workspace sidebar setGroupBy clears collapsedGroups', () => {
    const group = makeGroup({
      threads: [makeThread('t1', { title: 'Thread 1' })]
    })
    renderGroupRow(group)

    fireEvent.click(screen.getByRole('button', { name: 'Hide threads in Launch Crew' }))
    expect(document.querySelector('[data-bot-group-threads]')).toBeNull()

    act(() => {
      useAppStore.getState().setGroupBy('workspace-status')
    })

    expect(document.querySelector('[data-bot-group-threads]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Hide threads in Launch Crew' })).not.toBeNull()
  })
})
