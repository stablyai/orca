import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { displayedTabNavOrder } from './bot-home-tab-order'
import { moveActiveTab } from '@/lib/workspace/tabs/workspace-tab-commands'
import { buildRecentTabSwitcherModel } from '../tab-bar/recent-switcher/recent-tab-switching'
import type * as BotCatalog from '@/lib/bot-catalog-read'
import type * as TabGroupLayoutOwnerCommands from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'

const WORKSPACE = 'folder:ws-1'

vi.mock('@/lib/bot-catalog-read', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalog>()),
  readBotsEnabled: () => true,
  readBots: () => [
    { id: 'bot-1', hostId: 'local', chatSessionId: 'home-session', folderWorkspaceId: 'ws-1' }
  ]
}))

const requested = vi.hoisted((): { tabOrder: string[] | undefined } => ({ tabOrder: undefined }))

// Main owns layout here, so record the order this window asks main for.
vi.mock(
  '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands',
  async (importOriginal) => ({
    ...(await importOriginal<typeof TabGroupLayoutOwnerCommands>()),
    reorderTabInGroup: (_worktreeId: string, reorder: { tabOrder: string[] }) => {
      requested.tabOrder = reorder.tabOrder
      return true
    }
  })
)

function chatTab(id: string, entityId = `${id}-session`): Tab {
  return {
    id,
    entityId,
    groupId: 'group-1',
    worktreeId: WORKSPACE,
    executionHostId: 'local',
    contentType: 'agent-session',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

/** One group in `tabOrder`; the tab bar draws Home first wherever it is stored. */
function seed(activeTabId: string, tabOrder = ['a', 'home', 'b']): void {
  const tabs = [chatTab('a'), chatTab('home', 'home-session'), chatTab('b')]
  const group: TabGroup = {
    id: 'group-1',
    worktreeId: WORKSPACE,
    activeTabId,
    tabOrder
  }
  useAppStore.setState({
    activeWorktreeId: WORKSPACE,
    activeGroupIdByWorktree: { [WORKSPACE]: 'group-1' },
    groupsByWorktree: { [WORKSPACE]: [group] },
    unifiedTabsByWorktree: { [WORKSPACE]: tabs }
  })
}

function storedOrder(): string[] | undefined {
  return requested.tabOrder ?? useAppStore.getState().groupsByWorktree[WORKSPACE]?.[0]?.tabOrder
}

afterEach(() => {
  requested.tabOrder = undefined
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('displayedTabNavOrder', () => {
  it('keeps the positional Ctrl+Tab switcher in the displayed Home-first order', () => {
    seed('a')
    const model = buildRecentTabSwitcherModel(useAppStore.getState(), WORKSPACE, 'sequential')
    expect(model?.items.map((item) => item.tabId)).toEqual(['home', 'a', 'b'])
    expect(model?.activeIndex).toBe(1)
  })

  it('orders keyboard navigation as the tab bar draws it, Home first', () => {
    seed('a')
    const { refs, pinnedHomeTabId } = displayedTabNavOrder(useAppStore.getState(), WORKSPACE)
    expect(refs.map((ref) => ref.tabId)).toEqual(['home', 'a', 'b'])
    expect(pinnedHomeTabId).toBe('home')
  })

  it('keeps the stored order where no bot calls the workspace home', () => {
    seed('a')
    const { refs, pinnedHomeTabId } = displayedTabNavOrder(useAppStore.getState(), WORKSPACE, null)
    expect(refs.map((ref) => ref.tabId)).toEqual(['a', 'home', 'b'])
    expect(pinnedHomeTabId).toBeNull()
  })
})

describe('moveActiveTab beside a pinned Home', () => {
  it('moves a tab past its drawn neighbor, not past the hidden stored Home', () => {
    seed('b')
    moveActiveTab(WORKSPACE, -1)
    // Drawn [Home, a, b] becomes [Home, b, a]; Home stays first wherever it is stored.
    expect(storedOrder()).toEqual(['b', 'a', 'home'])
  })

  it('never moves a tab ahead of Home', () => {
    seed('a', ['home', 'a', 'b'])
    moveActiveTab(WORKSPACE, -1)
    expect(storedOrder()).toEqual(['home', 'a', 'b'])
  })

  it('never moves Home itself', () => {
    seed('home')
    moveActiveTab(WORKSPACE, 1)
    expect(storedOrder()).toEqual(['a', 'home', 'b'])
  })
})
