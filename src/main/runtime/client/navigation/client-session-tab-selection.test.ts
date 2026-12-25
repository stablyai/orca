import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionClientTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { buildHeadlessMobileSessionTabGroups } from '../../terminal/surface/mobile-session-layout-projection'
import { MobileSessionSnapshotsByWorktree } from '../../session-tabs/publication/mobile-session-snapshots-by-worktree'
import { projectStructuredSessionTab } from '../../session-tabs/chat/structured-session-tab-publication'
import { ClientSessionTabSelectionStore } from './client-session-tab-selection'

const WORKTREE = 'wt-1'
const SESSION_ID = 'chat-1'
const CHAT_ID = `agent-session:${SESSION_ID}`

function hostWithSelections() {
  const selections = new ClientSessionTabSelectionStore()
  const runtime = {
    mobileSessionTabsByWorktree: new MobileSessionSnapshotsByWorktree(),
    storeMobileSessionSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot) {
      runtime.mobileSessionTabsByWorktree.set(worktreeId, snapshot)
      return snapshot
    },
    reopenClosedMobileSessionTab: (worktreeId: string, tabId: string) =>
      selections.reopenForAllClients(worktreeId, tabId)
  }
  const publishChat = () =>
    projectStructuredSessionTab(
      runtime,
      { workspaceId: WORKTREE, sessionId: SESSION_ID, agent: 'claude', activate: false },
      () => {}
    )
  const frame = (): RuntimeMobileSessionTabsResult => {
    const stored = runtime.mobileSessionTabsByWorktree.get(WORKTREE)!
    return { ...stored, tabs: stored.tabs.filter((tab) => tab.type === 'agent-session') }
  }
  const shown = (client: string) => selections.project(frame(), client).tabs.map((tab) => tab.id)
  return { selections, runtime, publishChat, frame, shown }
}

function headlessTerminalSnapshot(
  parentIds: readonly string[],
  activeParentId: string,
  existing?: RuntimeMobileSessionTabsResult
): RuntimeMobileSessionTabsResult {
  const tabs: RuntimeMobileSessionClientTab[] = parentIds.map((parentId) => ({
    type: 'terminal',
    id: `${parentId}::1`,
    title: parentId,
    parentTabId: parentId,
    leafId: `${parentId}::1`,
    isActive: parentId === activeParentId,
    status: 'pending-handle',
    terminal: null
  }))
  const activeTab = tabs.find((tab) => tab.isActive) ?? null
  return {
    worktree: WORKTREE,
    publicationEpoch: 'epoch',
    snapshotVersion: 1,
    activeGroupId: null,
    activeTabId: activeTab?.id ?? null,
    activeTabType: 'terminal',
    tabGroups: buildHeadlessMobileSessionTabGroups(WORKTREE, tabs, activeTab, existing?.tabGroups),
    tabs
  }
}

describe('client tab selection recency', () => {
  it('returns to the initially shown headless tab after closing the first client selection', () => {
    const selections = new ClientSessionTabSelectionStore()
    const open = headlessTerminalSnapshot(['A', 'B', 'C'], 'C')
    expect(selections.project(open, 'client').activeTabId).toBe('C::1')

    selections.activate(open, 'client', 'A::1')
    selections.forgetTabs(WORKTREE, ['A::1', 'A'])

    const afterClose = headlessTerminalSnapshot(['B', 'C'], 'C', open)
    expect(selections.project(afterClose, 'client').activeTabId).toBe('C::1')
  })
})

describe('closed chat tabs across clients', () => {
  it('shows a reopened chat to a client that missed its close, and hides stale echoes until then', () => {
    const host = hostWithSelections()
    host.publishChat()
    expect(host.shown('phone')).toEqual([CHAT_ID])

    // Closed while a stale frame still lists it: every client keeps it hidden.
    host.selections.forgetTabs(WORKTREE, [CHAT_ID])
    expect(host.shown('phone')).toEqual([])

    // The host drops the row and later reopens the same chat while the phone is away.
    const open = host.frame()
    host.runtime.storeMobileSessionSnapshot(WORKTREE, { ...open, tabs: [], tabGroups: [] })
    host.publishChat()

    expect(host.shown('phone')).toEqual([CHAT_ID])
  })

  it('reopens a single client last closed tab cleanly', () => {
    const host = hostWithSelections()
    host.publishChat()
    expect(host.shown('phone')).toEqual([CHAT_ID])

    host.selections.forgetTabs(WORKTREE, [CHAT_ID])
    expect(host.shown('phone')).toEqual([])

    expect(
      host.selections.reopen(host.frame(), 'phone', CHAT_ID).tabs.map((tab) => tab.id)
    ).toEqual([CHAT_ID])
  })
})

it('keeps the moved active tab selected in its destination group after closing the other group', () => {
  const selections = new ClientSessionTabSelectionStore()
  const client = 'phone'
  const initial: RuntimeMobileSessionTabsResult = {
    worktree: WORKTREE,
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: 'L',
    activeTabId: 'A::1',
    activeTabType: 'terminal',
    tabGroups: [
      { id: 'L', activeTabId: 'A', tabOrder: ['A', 'B'] },
      { id: 'R', activeTabId: 'C', tabOrder: ['C'] }
    ],
    tabGroupLayout: {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'L' },
      second: { type: 'leaf', groupId: 'R' }
    },
    tabs: ['A', 'B', 'C'].map((id) => ({
      type: 'terminal',
      id: `${id}::1`,
      title: id,
      parentTabId: id,
      leafId: '1',
      status: 'pending-handle',
      terminal: null,
      isActive: id === 'A'
    }))
  }
  const moved: RuntimeMobileSessionTabsResult = {
    ...initial,
    snapshotVersion: 2,
    tabGroups: [
      { id: 'L', activeTabId: 'A', tabOrder: ['A'] },
      { id: 'R', activeTabId: 'C', tabOrder: ['C', 'B'] }
    ]
  }
  const closed: RuntimeMobileSessionTabsResult = {
    ...moved,
    snapshotVersion: 3,
    activeGroupId: 'R',
    activeTabId: 'C::1',
    tabGroups: [{ id: 'R', activeTabId: 'C', tabOrder: ['C', 'B'] }],
    tabGroupLayout: { type: 'leaf', groupId: 'R' },
    tabs: moved.tabs
      .filter((tab) => tab.id !== 'A::1')
      .map((tab) => ({ ...tab, isActive: tab.id === 'C::1' }))
  }

  selections.project(initial, client)
  selections.activate(initial, client, 'B::1')

  const projected = selections.project(moved, client)
  expect(projected).toMatchObject({
    activeTabId: 'B::1',
    activeGroupId: 'R',
    tabGroups: [{ id: 'L' }, { id: 'R', activeTabId: 'B' }]
  })

  selections.activate(moved, client, 'A::1')
  selections.forgetTabs(WORKTREE, ['A', 'A::1'])

  expect(selections.project(closed, client).activeTabId).toBe('B::1')
})

it('shows a replacement chat only where the chat it replaced was shown', () => {
  const selections = new ClientSessionTabSelectionStore()
  const row = (id: string) => ({
    type: 'agent-session' as const,
    id,
    title: id,
    sessionId: id,
    agent: 'claude' as const,
    isActive: false
  })
  const frame = (version: number, left: string[]): RuntimeMobileSessionTabsResult => ({
    worktree: WORKTREE,
    publicationEpoch: 'epoch-1',
    snapshotVersion: version,
    activeGroupId: 'L',
    activeTabId: left[0],
    activeTabType: 'agent-session',
    tabGroups: [
      { id: 'L', activeTabId: left[0], tabOrder: left },
      { id: 'R', activeTabId: 'side', tabOrder: ['side'] }
    ],
    tabs: [...left, 'side'].map(row)
  })
  const before = frame(1, ['home', 'other'])
  selections.activate(before, 'on-home', 'home')
  selections.activate(before, 'on-other', 'other')
  selections.activate(before, 'split', 'home')
  selections.activate(before, 'split', 'side')
  selections.activate(before, 'moves-on', 'home')

  const move = selections.holdShownTab(WORKTREE, 'home')
  const closed = frame(2, ['other'])
  for (const client of ['on-home', 'on-other', 'split', 'moves-on']) {
    selections.project(closed, client)
  }
  selections.activate(closed, 'moves-on', 'side')
  const replaced = frame(3, ['new-home', 'other'])
  move('new-home')

  const shown = (client: string) => {
    const view = selections.project(replaced, client)
    return [view.activeTabId, view.tabGroups?.[0]?.activeTabId]
  }
  expect(shown('on-home')).toEqual(['new-home', 'new-home'])
  expect(shown('on-other')).toEqual(['other', 'other'])
  expect(shown('split')).toEqual(['side', 'new-home'])
  expect(shown('moves-on')[0]).toBe('side')
})
