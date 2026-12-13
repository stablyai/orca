import { beforeEach, expect, it, vi } from 'vitest'
import { runQuickCommandInNewTab } from './run-quick-command-in-new-tab'

type MockStoreState = {
  settings?: { shellCommandWrapper?: string }
  createTab: ReturnType<typeof vi.fn>
  setActiveTabType: ReturnType<typeof vi.fn>
  setRecentQuickCommandForGroup: ReturnType<typeof vi.fn>
  unifiedTabsByWorktree: Record<
    string,
    { entityId: string; contentType: string; groupId: string }[]
  >
  activeGroupIdByWorktree: Record<string, string>
}

const mocks = vi.hoisted(() => ({
  state: null as MockStoreState | null,
  persistAgentLaunchTabOrder: vi.fn(),
  launchAgentInNewTabWithOutcome: vi.fn()
}))

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => mocks.state as MockStoreState }
}))

vi.mock('@/lib/agent-session/launch/pane/launch-agent-tab-order', () => ({
  persistAgentLaunchTabOrder: mocks.persistAgentLaunchTabOrder
}))

vi.mock('@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab', () => ({
  launchAgentInNewTabWithOutcome: mocks.launchAgentInNewTabWithOutcome
}))

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

function createStoreState(): MockStoreState {
  return {
    settings: { shellCommandWrapper: 'devenv shell -- $CMD' },
    createTab: vi.fn(() => ({ id: 'tab-new' })),
    setActiveTabType: vi.fn(),
    setRecentQuickCommandForGroup: vi.fn(),
    unifiedTabsByWorktree: {
      'wt-1': [{ entityId: 'tab-new', contentType: 'terminal', groupId: 'group-1' }]
    },
    activeGroupIdByWorktree: { 'wt-1': 'group-1' }
  }
}

beforeEach(() => {
  mocks.state = createStoreState()
  mocks.persistAgentLaunchTabOrder.mockReset()
  mocks.launchAgentInNewTabWithOutcome.mockReset()
})

it('wraps direct window-owned quick-command startup before the pane starts', () => {
  const state = mocks.state as MockStoreState

  runQuickCommandInNewTab({
    command: {
      id: 'status',
      label: 'Status',
      action: 'terminal-command',
      command: 'git status',
      appendEnter: true
    },
    worktreeId: 'wt-1',
    groupId: 'group-1'
  })

  expect(state.createTab).toHaveBeenCalledWith('wt-1', 'group-1', undefined, {
    quickCommandLabel: 'Status',
    pendingStartup: { command: 'devenv shell -- git status' }
  })
})
