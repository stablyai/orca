// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry, AgentStatusState } from '../../../../shared/agent-status/contracts/agent-status-types'
import {
  chatPaneKey,
  chatPaneKeySessionId
} from '../../../../shared/agent-session/view/chat-pane-address'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import type { FolderRow } from './folders/bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import { useFolderFilter } from './use-folder-filter'
import { useFolderRunning } from './bot-folder-running'

const activateWorktreeAgentPane = vi.fn()
const openBotSession = vi.fn()
const toastInfo = vi.fn()
vi.mock('sonner', () => ({ toast: { info: (...args: unknown[]) => toastInfo(...args) } }))
vi.mock('@/components/sidebar/workspace-card/activity/use-worktree-agent-activation', () => ({
  activateWorktreeAgentPane: (...args: unknown[]) => activateWorktreeAgentPane(...args)
}))
vi.mock('./chats/bot-session-open', () => ({
  openBotSession: (...args: unknown[]) => openBotSession(...args)
}))

// CR7-2: the folder bell counts every done row with an unread marker (useFolderRunning), chat panes
// and terminal panes alike. Navigation must cover the same batch: chat panes open their session,
// terminal panes activate their own pane — never silently dropped.
const KEY = 'orca.botSidebarFolders.v1'
const leaf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const botEntry = (id: string): Entry =>
  ({
    kind: 'bot',
    id,
    bot: makeTestBot({ id, name: id, folderWorkspaceId: `h-${id}`, paused: false }),
    home: makeFolderWorkspace({ id: `h-${id}`, folderPath: `/bots/${id}` })
  }) as Entry

const homeKey = folderWorkspaceKey('h-c1')
const TAB_ID = 'tab-h-c1'

function statusRow(paneKey: string, homeId: string, state: AgentStatusState, at: number): AgentStatusEntry {
  return {
    paneKey,
    worktreeId: folderWorkspaceKey(homeId),
    state,
    prompt: '',
    stateStartedAt: at,
    updatedAt: at,
    turnEndedAt: at,
    stateHistory: []
  }
}

/** Installs the pane rows on the real store with the home's terminal tab registered for the projection. */
function seed(rows: readonly { paneKey: string; state: AgentStatusState; at: number }[], unread: string[]): void {
  const terminalRows = rows.filter((row) => !chatPaneKeySessionId(row.paneKey))
  const chatRows = rows.filter((row) => chatPaneKeySessionId(row.paneKey))
  const tabs = terminalRows.length
    ? [
        {
          id: TAB_ID,
          title: 'agent',
          kind: 'terminal',
          worktreeId: homeKey,
          groupId: 'g',
          executionHostId: 'local',
          panes: terminalRows.map((row) => ({
            id: row.paneKey.slice(row.paneKey.lastIndexOf(':') + 1)
          }))
        }
      ]
    : []
  useAppStore.setState({
    tabsByWorktree: { [homeKey]: tabs } as never,
    // Chat pane rows reach the projection through their own structured tab (the conversation address).
    unifiedTabsByWorktree: {
      [homeKey]: chatRows.map((row) => ({
        id: `chat-${chatPaneKeySessionId(row.paneKey)}`,
        title: 'chat',
        contentType: 'agent-session',
        entityId: chatPaneKeySessionId(row.paneKey),
        agentSessionAgent: 'claude',
        worktreeId: homeKey,
        groupId: 'g',
        executionHostId: 'local'
      }))
    } as never,
    agentStatusByPaneKey: acceptedAgentStatuses(
      rows.map((row) => [row.paneKey, statusRow(row.paneKey, 'h-c1', row.state, row.at)])
    ) as never,
    unreadAgentCompletionPanes: Object.fromEntries(
      unread.map((key) => [key, 'agent-completion' as const])
    ) as never
  })
}

function rowOf(id: string, members: Entry[]): FolderRow<Entry> {
  return {
    kind: 'folder',
    id: `folder:${id}`,
    folder: { id, name: id, icon: 'Layers', folded: false, keys: members.map((m) => m.id) } as never,
    members
  }
}

function mount(members: Entry[]) {
  const rows = [rowOf('f-c', members)]
  const hook = renderHook(() => ({
    filter: useFolderFilter(rows),
    running: useFolderRunning(members)
  }))
  const jump = async (): Promise<void> => {
    await act(async () => {
      hook.result.current!.filter.folderProps(rows[0]!).onJumpDone()
    })
    await act(async () => {
      await Promise.resolve()
    })
  }
  return { ...hook, jump }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  vi.stubGlobal('api', { ui: { set: async () => {} } })
  localStorage.clear()
  localStorage.setItem(KEY, JSON.stringify({ folders: [], loose: [] }))
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses([]) as never,
    unreadAgentCompletionPanes: {},
    collapsedGroups: new Set<string>()
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  useAppStore.setState({ unreadAgentCompletionPanes: {} })
})

describe('CR7-2: the bell count and its jump cover the same done+unread panes', () => {
  it('a folder with only one terminal pane: count 1, one click activates that terminal pane (no silent click)', async () => {
    const c1 = botEntry('c1')
    const terminalPane = `${TAB_ID}:${leaf(1)}`
    seed([{ paneKey: terminalPane, state: 'done', at: 10 }], [terminalPane])
    const h = mount([c1])
    expect(h.result.current!.running.doneUnread, 'bell count for the terminal pane').toBe(1)

    await h.jump()
    expect(activateWorktreeAgentPane, 'terminal pane activated through the workspace pane path').toHaveBeenCalledTimes(1)
    expect(activateWorktreeAgentPane).toHaveBeenCalledWith(homeKey, TAB_ID, terminalPane, 'local')
    expect(openBotSession, 'no chat session for a terminal pane').not.toHaveBeenCalled()
  })

  it('mixed chat + terminal done hits: clicks walk newest-first, opening the chat session and the terminal pane respectively', async () => {
    const c1 = botEntry('c1')
    const sessionId = 'session-abc'
    const chatPane = chatPaneKey(sessionId)
    const terminalPane = `${TAB_ID}:${leaf(2)}`
    seed(
      [
        { paneKey: chatPane, state: 'done', at: 20 },
        { paneKey: terminalPane, state: 'done', at: 10 }
      ],
      [chatPane, terminalPane]
    )
    const h = mount([c1])
    expect(h.result.current!.running.doneUnread, 'count covers both').toBe(2)

    await h.jump()
    expect(openBotSession, 'newest hit is the chat').toHaveBeenCalledTimes(1)
    expect(openBotSession.mock.calls[0]![1]).toBe(sessionId)
    expect(activateWorktreeAgentPane, 'terminal not reached yet').not.toHaveBeenCalled()

    await h.jump()
    expect(activateWorktreeAgentPane, 'second hit is the terminal pane').toHaveBeenCalledTimes(1)
    expect(activateWorktreeAgentPane).toHaveBeenCalledWith(homeKey, TAB_ID, terminalPane, 'local')
  })

  it('count parity: doneUnread equals the number of jumps that open something, for a mixed batch', async () => {
    const c1 = botEntry('c1')
    const chatPane = chatPaneKey('session-xyz')
    const termA = `${TAB_ID}:${leaf(3)}`
    const termB = `${TAB_ID}:${leaf(4)}`
    seed(
      [
        { paneKey: chatPane, state: 'done', at: 30 },
        { paneKey: termA, state: 'done', at: 20 },
        { paneKey: termB, state: 'done', at: 10 }
      ],
      [chatPane, termA, termB]
    )
    const h = mount([c1])
    const counted = h.result.current!.running.doneUnread
    expect(counted).toBe(3)
    for (let i = 0; i < counted; i += 1) {
      await h.jump()
    }
    const opened = openBotSession.mock.calls.length + activateWorktreeAgentPane.mock.calls.length
    expect(opened, 'every counted pane was opened once').toBe(counted)
    expect(openBotSession).toHaveBeenCalledTimes(1)
    expect(activateWorktreeAgentPane).toHaveBeenCalledTimes(2)
  })

describe('WR-1 (CR8): a legacy pane key that cannot be parsed is retired with a toast, not silently skipped', () => {
  it('done+unread legacy numeric paneKey: the click tells the user and retires the row instead of advancing the cursor', async () => {
    const c1 = botEntry('c1')
    const legacyPane = `${TAB_ID}:5`
    seed([{ paneKey: legacyPane, state: 'done', at: 10 }], [legacyPane])
    const h = mount([c1])
    expect(h.result.current!.running.doneUnread, 'bell count includes it').toBe(1)
    await h.jump()
    expect(openBotSession, 'no chat session').not.toHaveBeenCalled()
    expect(activateWorktreeAgentPane, 'no terminal activated for an unparseable key').not.toHaveBeenCalled()
    expect(toastInfo, 'the user is told (stale pane)').toHaveBeenCalled()
  })
})
})
