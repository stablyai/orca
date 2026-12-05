import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WindowOwnershipClient from '@/lib/workspace/ownership/window-ownership-client'
import { getDefaultUIState } from '../../../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'

const identityState = vi.hoisted(() => ({ isMain: false }))

vi.mock('@/lib/workspace/ownership/window-ownership-client', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowOwnershipClient>()
  return {
    ...actual,
    isMainWindow: () => identityState.isMain
  }
})

import { useAppStore } from '../../index'
import {
  capturePersistedUIWriteBaseline,
  diffPersistedUIWriteFields
} from './persisted-ui-write-baseline'

function makePersistedUI(overrides: Partial<PersistedUIState> = {}): PersistedUIState {
  return {
    ...getDefaultUIState(),
    sidebarOpen: true,
    sidebarWidth: 280,
    rightSidebarOpen: true,
    rightSidebarWidth: 350,
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'files',
    activityBarPosition: 'top',
    statusBarVisible: true,
    markdownTocPanelWidth: 240,
    combinedDiffFileTreeWidth: 256,
    groupBy: 'repo',
    sortBy: 'recent',
    collapsedGroups: [],
    hideSleepingWorkspaces: false,
    alwaysShowDefaultBranchWorkspace: true,
    hideDefaultBranchWorkspace: false,
    hideAutomationGeneratedWorkspaces: false,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    petVisible: true,
    ...overrides
  }
}

describe('secondary window sync hydration isolation', () => {
  beforeEach(() => {
    identityState.isMain = false
    useAppStore.setState({
      persistedUIReady: false,
      persistedUIWriteBaseline: null,
      persistedUIWriteInFlightCounts: {},
      persistedUIWriteBaselineGeneration: 0
    })
  })

  it('preserves secondary window chrome fields on sync while adopting shared updates', () => {
    const store = useAppStore.getState()
    store.hydratePersistedUI(
      makePersistedUI({
        rightSidebarOpen: true,
        rightSidebarWidth: 420,
        rightSidebarTab: 'source-control',
        activityBarPosition: 'side',
        sidebarOpen: false,
        sidebarWidth: 340,
        statusBarVisible: false,
        markdownTocPanelWidth: 300,
        combinedDiffFileTreeWidth: 320,
        groupBy: 'workspace-status',
        sortBy: 'name',
        collapsedGroups: ['g1'],
        hideSleepingWorkspaces: true,
        alwaysShowDefaultBranchWorkspace: false,
        hideDefaultBranchWorkspace: true,
        hideAutomationGeneratedWorkspaces: true,
        hideCliCreatedWorkspaces: true,
        hideDetachedHeadWorkspaces: true,
        hideWorkspacesFromOtherDevices: true,
        petVisible: true
      }),
      'startup'
    )

    // Simulate a sync broadcast carrying main's different chrome values plus a shared petVisible flip.
    useAppStore.getState().hydratePersistedUI(
      makePersistedUI({
        rightSidebarOpen: false,
        rightSidebarWidth: 260,
        rightSidebarTab: 'checks',
        activityBarPosition: 'top',
        sidebarOpen: true,
        sidebarWidth: 230,
        statusBarVisible: true,
        markdownTocPanelWidth: 200,
        combinedDiffFileTreeWidth: 200,
        groupBy: 'repo',
        sortBy: 'recent',
        collapsedGroups: [],
        hideSleepingWorkspaces: false,
        alwaysShowDefaultBranchWorkspace: true,
        hideDefaultBranchWorkspace: false,
        hideAutomationGeneratedWorkspaces: false,
        hideCliCreatedWorkspaces: false,
        hideDetachedHeadWorkspaces: false,
        hideWorkspacesFromOtherDevices: false,
        petVisible: false
      }),
      'sync'
    )

    const next = useAppStore.getState()
    expect(next.petVisible).toBe(false)
    expect(next.rightSidebarOpen).toBe(true)
    expect(next.rightSidebarWidth).toBe(420)
    expect(next.rightSidebarTab).toBe('source-control')
    expect(next.activityBarPosition).toBe('side')
    expect(next.sidebarOpen).toBe(false)
    expect(next.sidebarWidth).toBe(340)
    expect(next.statusBarVisible).toBe(false)
    expect(next.markdownTocPanelWidth).toBe(300)
    expect(next.combinedDiffFileTreeWidth).toBe(320)
    expect(next.groupBy).toBe('workspace-status')
    expect(next.sortBy).toBe('name')
    expect([...next.collapsedGroups]).toEqual(['g1'])
    expect(next.showSleepingWorkspaces).toBe(false)
    expect(next.alwaysShowDefaultBranchWorkspace).toBe(false)
    expect(next.hideDefaultBranchWorkspace).toBe(true)
    expect(next.hideAutomationGeneratedWorkspaces).toBe(true)
    expect(next.hideCliCreatedWorkspaces).toBe(true)
    expect(next.hideDetachedHeadWorkspaces).toBe(true)
    expect(next.hideWorkspacesFromOtherDevices).toBe(true)
  })

  it('retains a pending unsaved secondary chrome edit as dirty across a sync broadcast', () => {
    useAppStore
      .getState()
      .hydratePersistedUI(makePersistedUI({ rightSidebarOpen: true }), 'startup')
    // Local unsaved toggle before the 150ms writer debounce fires.
    useAppStore.getState().setRightSidebarOpen(false)

    useAppStore
      .getState()
      .hydratePersistedUI(makePersistedUI({ rightSidebarOpen: true, petVisible: false }), 'sync')

    const state = useAppStore.getState()
    expect(state.rightSidebarOpen).toBe(false)
    expect(state.petVisible).toBe(false)
    const dirty = diffPersistedUIWriteFields(
      capturePersistedUIWriteBaseline(state),
      state.persistedUIWriteBaseline!
    )
    expect(dirty.rightSidebarOpen).toBe(false)
  })

  it('still applies sync broadcasts on main window for single-window and mobile sync parity', () => {
    identityState.isMain = true
    useAppStore.getState().hydratePersistedUI(makePersistedUI({ groupBy: 'repo' }), 'startup')
    useAppStore.getState().hydratePersistedUI(makePersistedUI({ groupBy: 'pr-status' }), 'sync')
    expect(useAppStore.getState().groupBy).toBe('pr-status')
  })
})
