import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab, TabGroup } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { displayedTabNavOrder } from './bot-home-tab-order'
import { moveActiveTab } from '@/lib/workspace/tabs/workspace-tab-commands'
import type * as TabGroupLayoutOwnerCommands from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import type * as BotCatalog from '@/lib/bot-catalog'

const WORKSPACE = 'folder:ws-1'

const reorders = vi.hoisted(() => {
  const calls: { tabOrder: string[] }[] = []
  return { calls }
})

vi.mock(
  '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands',
  async (importOriginal) => ({
    ...(await importOriginal<typeof TabGroupLayoutOwnerCommands>()),
    reorderTabInGroup: (_worktreeId: string, request: { tabOrder: string[] }) => {
      reorders.calls.push(request)
    }
  })
)

vi.mock('@/lib/bot-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof BotCatalog>()),
  readBotsEnabled: () => true,
  readBots: () => [
    { id: 'bot-1', hostId: 'local', chatSessionId: 'home-session', folderWorkspaceId: 'ws-1' }
  ]
}))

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

/** One group whose stored order puts Home second; the tab bar draws Home first. */
function seed(activeTabId: string): void {
  const tabs = [chatTab('a'), chatTab('home', 'home-session'), chatTab('b')]
  const group: TabGroup = {
    id: 'group-1',
    worktreeId: WORKSPACE,
    activeTabId,
    tabOrder: ['a', 'home', 'b']
  }
  useAppStore.setState({
    activeWorktreeId: WORKSPACE,
    activeGroupIdByWorktree: { [WORKSPACE]: 'group-1' },
    groupsByWorktree: { [WORKSPACE]: [group] },
    unifiedTabsByWorktree: { [WORKSPACE]: tabs }
  })
}

afterEach(() => {
  reorders.calls.length = 0
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('displayedTabNavOrder', () => {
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
    expect(moveActiveTab(WORKSPACE, -1)).toBe(true)
    // Drawn [Home, a, b] becomes [Home, b, a]; Home stays first wherever it is stored.
    expect(reorders.calls.at(-1)?.tabOrder).toEqual(['b', 'a', 'home'])
  })

  it('never moves a tab ahead of Home', () => {
    seed('a')
    expect(moveActiveTab(WORKSPACE, -1)).toBe(false)
    expect(reorders.calls).toEqual([])
  })

  it('never moves Home itself', () => {
    seed('home')
    expect(moveActiveTab(WORKSPACE, 1)).toBe(false)
    expect(reorders.calls).toEqual([])
  })
})
