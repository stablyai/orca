import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotGroup } from '../../../shared/bots/bot-group'

const mocks = vi.hoisted(() => ({
  fetchFolderWorkspaces: vi.fn<(args: unknown) => Promise<void>>(),
  activateAndRevealFolderWorkspaceWithOutcome: vi.fn(),
  createUnifiedTab: vi.fn(),
  activateTab: vi.fn(),
  setActiveTabType: vi.fn(),
  focusGroup: vi.fn(),
  openContentTabThroughLayoutOwner: vi.fn(() => false),
  ensureWorktreeRootGroup: vi.fn(() => 'group-layout-1')
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      fetchFolderWorkspaces: mocks.fetchFolderWorkspaces,
      unifiedTabsByWorktree: {},
      activeGroupIdByWorktree: {},
      getTab: () => undefined,
      focusGroup: mocks.focusGroup,
      activateTab: mocks.activateTab,
      setActiveTabType: mocks.setActiveTabType,
      createUnifiedTab: mocks.createUnifiedTab,
      ensureWorktreeRootGroup: mocks.ensureWorktreeRootGroup
    })
  }
}))
vi.mock('./workspace/activation/worktree-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: mocks.activateAndRevealFolderWorkspaceWithOutcome
}))
vi.mock('./bot-group-list', () => ({
  refreshBotHostGroups: vi.fn()
}))
vi.mock('./bot-hosts', () => ({
  botTarget: () => ({ kind: 'local' as const }),
  callBotRpc: vi.fn()
}))
vi.mock('./bot-group-rpc', () => ({
  callBotGroupRpc: vi.fn()
}))
vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'Local'
}))
vi.mock('@/runtime/workspace-layout/intents/layout-owner-content-tab-open', () => ({
  openContentTabThroughLayoutOwner: mocks.openContentTabThroughLayoutOwner
}))

import { openBotGroupRoom } from './bot-group-catalog'

const group: BotGroup = {
  id: 'group-1',
  name: 'Release Crew',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'release-crew',
  folderWorkspaceId: 'home-1',
  replyMode: { kind: 'mentions' },
  members: []
}

describe('openBotGroupRoom', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.fetchFolderWorkspaces.mockResolvedValue(undefined)
    mocks.activateAndRevealFolderWorkspaceWithOutcome.mockReturnValue({ opened: {} })
    mocks.createUnifiedTab.mockReturnValue({ id: 'room-tab-1' })
    mocks.openContentTabThroughLayoutOwner.mockReturnValue(false)
  })

  it('aborts before activating workspace or opening a tab when signal aborts during fetchFolderWorkspaces', async () => {
    const controller = new AbortController()
    let resolveFetch!: () => void
    mocks.fetchFolderWorkspaces.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveFetch = resolve
        })
    )

    const opening = openBotGroupRoom(group, 'group-1', 'Release Crew', {
      signal: controller.signal
    })

    controller.abort()
    resolveFetch()
    await opening

    expect(mocks.activateAndRevealFolderWorkspaceWithOutcome).not.toHaveBeenCalled()
    expect(mocks.createUnifiedTab).not.toHaveBeenCalled()
    expect(mocks.activateTab).not.toHaveBeenCalled()
  })

  it('activates workspace and opens the room tab when signal stays active', async () => {
    const controller = new AbortController()

    await openBotGroupRoom(group, 'group-1', 'Release Crew', {
      signal: controller.signal
    })

    expect(mocks.activateAndRevealFolderWorkspaceWithOutcome).toHaveBeenCalledWith('home-1', {
      executionHostId: 'local',
      revealInSidebar: false
    })
    expect(mocks.createUnifiedTab).toHaveBeenCalledWith('folder:home-1', 'room', {
      entityId: 'group-1',
      executionHostId: 'local',
      label: 'Release Crew'
    })
    expect(mocks.activateTab).toHaveBeenCalledWith('room-tab-1', { worktreeId: 'folder:home-1' })
  })
})
