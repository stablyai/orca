// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ResourceUsageStatusSegment } from './ResourceUsageStatusSegment'

vi.mock('./use-resource-usage-status-controller', () => ({
  useResourceUsageStatusController: () => ({
    open: true,
    setOpen: vi.fn(),
    sortOption: 'memory',
    setSortOption: vi.fn(),
    collapsedRepos: new Set(),
    collapsedWorktrees: new Set(),
    appCollapsed: true,
    setAppCollapsed: vi.fn(),
    activeWorktreeId: null,
    killConfirm: null,
    setKillConfirm: vi.fn(),
    killing: false,
    setPopoverBodyNode: vi.fn(),
    daemonActions: null,
    resourceSnapshot: null,
    memoryUnavailable: false,
    runtimeHostResources: [],
    runtimeHostNotices: [],
    spaceScanReady: false,
    recordFeatureInteraction: vi.fn(),
    unifiedRepos: [],
    teammateRows: null,
    orphanCount: 0,
    triggerSessionCount: 0,
    memoryMetricCopy: null,
    ownerSplit: null,
    commitToneClass: '',
    commitBadgeLabel: '',
    daemonUnreachable: false,
    sessionsOnlyError: false,
    resourceManagerTooltipLines: [],
    resourceManagerAriaLabel: '',
    toggleRepo: vi.fn(),
    toggleWorktree: vi.fn(),
    navigateToWorktree: vi.fn(),
    navigateToTab: vi.fn(),
    openChat: vi.fn(),
    takeChatOpenedClose: () => false,
    sharedAgentUsage: null,
    deleteWorktree: vi.fn(),
    handleOpenWorkspaceCleanup: vi.fn(),
    handleKillSession: vi.fn(),
    handleKillOrphans: vi.fn(),
    endingOrphans: false,
    runKillConfirmed: vi.fn(),
    openSpaceResults: vi.fn(),
    selectedTab: 'resources',
    setSelectedTab: vi.fn(),
    ptyViewActive: false,
    localPtyInventory: { observedAt: null, sessionInventory: { count: 0 } },
    ptyActions: {},
    ptySessionBindings: {},
    allWorktrees: [],
    repos: [],
    projectGroups: [],
    runtimePaneTitlesByTabId: {},
    resourceSessionBindings: { tabsByWorktree: {} },
    ptyActivityStamps: {},
    actionError: null,
    resourcesObservedAt: null,
    machine: {
      pickedHostId: null,
      followHostId: null,
      followLabel: null,
      shownHostId: null,
      shownLabel: null,
      hasOtherMachines: false
    },
    refreshResources: vi.fn(),
    refreshCleanupSessions: vi.fn()
  })
}))
vi.mock('./popover/resource-usage-status-trigger', () => ({
  renderResourceUsageStatusTrigger: () => null
}))
vi.mock('./popover/resource-usage-popover-summary', () => ({
  renderDaemonUnreachableBanner: () => null,
  renderResourceUsagePopoverHeaderActions: () => null,
  renderResourceUsageSummary: () => null
}))
vi.mock('./popover/resource-usage-popover-body', () => ({
  renderResourceUsagePopoverBody: () => null
}))
vi.mock('./popover/resource-usage-cleanup-panel', () => ({
  OrphanTerminalsBanner: () => null,
  ResourceUsageCleanupPanel: () => null
}))
vi.mock('./popover/resource-usage-kill-dialog', () => ({
  renderResourceUsageKillDialog: () => null
}))
vi.mock('./pty/ResourcePtyPanel', () => ({ ResourcePtyPanel: () => null }))
vi.mock('../../shared/useDaemonActions', () => ({ DaemonActionDialog: () => null }))

afterEach(cleanup)

it('names the resource manager tab bar for screen readers', async () => {
  render(<ResourceUsageStatusSegment />)
  expect(
    await screen.findByRole('tablist', { name: 'Resource Manager' }, { timeout: 15000 })
  ).toBeTruthy()
})
