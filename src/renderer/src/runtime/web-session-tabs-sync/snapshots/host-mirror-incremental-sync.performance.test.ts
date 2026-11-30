// Guards #52360: every host-mirror frame was marked full-resync, so projections walked every workspace per frame.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import {
  readRecordChanges,
  readTabMapChanges
} from '@/store/record-transitions/keyed-record-change-reads'
import { stageProjectionTopology } from '@/store/slices/agent-status/projection/agent-status-projection-topology'
import { AgentStatusProjectionState } from '@/store/slices/agent-status/projection/agent-status-projection-state'
import {
  collectDirtyMobileSessionWorkspaces,
  type MobileSessionPublicationSources
} from '@/runtime/sync-runtime-graph/mobile-session-dirty-workspaces'
import {
  excludeCrossPlacedEditorFiles,
  getOpenFileIndexes
} from '@/runtime/sync-runtime-graph/mobile-session-inputs'
import {
  ENV,
  LEAF_ID,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import { createWebSessionTabsSnapshotPatch } from './snapshot-api'
import { applyWebSessionTabsStorePatch } from './store-patch'
import {
  HOST_MIRROR_BULK_RESYNC_WORKSPACE_THRESHOLD,
  markHostMirrorPatchFullResync
} from './scoped-patch-annotation'
import type { AppState } from '@/store/types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

// Perf contract: live profile showed 20–24.7s/min Long Tasks & 700–1,100 MB/min V8 heap churn from
// unconditional markHostMirrorPatchFullResync destroying incremental diffs on every streaming frame.

const FLEET_SIZE = 500
const TARGET_INDEX = 7
const TARGET_WT = `${TEST_REPO.id}::/wt-${TARGET_INDEX}`
const SHARED_THEME = { mode: 'dark' as const, theme: { background: '#000', foreground: '#fff' } }
const EMPTY_DRAFTS = new Map<string, string>()
const EMPTY_AMBIGUOUS = new Set<string>()

function makePublicationSources(state: AppState): MobileSessionPublicationSources {
  return {
    state,
    publication: {
      browserTabsByWorktree: state.browserTabsByWorktree ?? {},
      openFileIndexes: excludeCrossPlacedEditorFiles(
        getOpenFileIndexes(state.openFiles),
        state.unifiedTabsByWorktree
      ),
      editorDraftVersionByFileId: EMPTY_DRAFTS,
      generatedTitlesEnabled: false,
      terminalTheme: SHARED_THEME
    },
    ambiguousTerminalTabIds: EMPTY_AMBIGUOUS
  }
}

function seedFleet(count: number) {
  const tabsByWorktree: Record<string, TerminalTab[]> = {}
  const unifiedTabsByWorktree: Record<string, Tab[]> = {}
  const groupsByWorktree: Record<string, TabGroup[]> = {}
  const layoutByWorktree: AppState['layoutByWorktree'] = {}
  const activeGroupIdByWorktree: Record<string, string> = {}
  const ptyIdsByTabId: Record<string, string[]> = {}
  const terminalLayoutsByTabId: AppState['terminalLayoutsByTabId'] = {}
  const worktrees: ReturnType<typeof makeWorktree>[] = []

  for (let i = 0; i < count; i += 1) {
    const worktreeId = `${TEST_REPO.id}::/wt-${i}`
    const tabId = `tab-${i}`
    const groupId = `group-${i}`
    worktrees.push(
      makeWorktree({
        id: worktreeId,
        repoId: TEST_REPO.id,
        path: `/wt-${i}`,
        branch: 'refs/heads/main',
        head: 'aaaa0000'
      })
    )
    tabsByWorktree[worktreeId] = [makeTab({ id: tabId, worktreeId, title: `Term ${i}` })]
    unifiedTabsByWorktree[worktreeId] = [
      {
        id: tabId,
        entityId: tabId,
        groupId,
        worktreeId,
        contentType: 'terminal',
        label: `Term ${i}`,
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    groupsByWorktree[worktreeId] = [
      { id: groupId, worktreeId, activeTabId: tabId, tabOrder: [tabId] }
    ]
    layoutByWorktree[worktreeId] = { type: 'leaf', groupId }
    activeGroupIdByWorktree[worktreeId] = groupId
    ptyIdsByTabId[tabId] = [`pty-${i}`]
    terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId: LEAF_ID },
      activeLeafId: LEAF_ID,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF_ID]: `pty-${i}` }
    }
  }

  return {
    repos: [TEST_REPO],
    worktreesByRepo: { [TEST_REPO.id]: worktrees },
    tabsByWorktree,
    unifiedTabsByWorktree,
    groupsByWorktree,
    layoutByWorktree,
    activeGroupIdByWorktree,
    ptyIdsByTabId,
    terminalLayoutsByTabId
  }
}

function makeTerminalSurface(parentTabId: string, terminal: string, title: string) {
  return {
    id: `${parentTabId}::${LEAF_ID}`,
    type: 'terminal' as const,
    title,
    isActive: true,
    status: 'ready' as const,
    parentTabId,
    leafId: LEAF_ID,
    terminal
  }
}

beforeEach(() => {
  resetWebSessionTabsSyncTestState()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('host-mirror incremental sync performance contracts', () => {
  it('incremental applyWebSessionTabsStorePatch emits addressed diffs so projection & mobile-dirty stay O(1)', () => {
    useAppStore.setState({
      ...seedFleet(FLEET_SIZE),
      activeWorktreeId: `${TEST_REPO.id}::/wt-0`,
      runtimePaneTitlesByTabId: {}
    })
    const before = useAppStore.getState()
    const beforeSources = makePublicationSources(before)

    const snapshot = makeSnapshot(
      [makeTerminalSurface(`host-tab-${TARGET_INDEX}`, 'term-7', 'Updated Shell')],
      { worktree: TARGET_WT, snapshotVersion: 2 }
    )
    applyWebSessionTabsStorePatch(
      createWebSessionTabsSnapshotPatch(snapshot, ENV),
      {
        frames: [
          {
            environmentId: ENV,
            worktreeId: TARGET_WT,
            source: snapshot,
            decision: { apply: true, settlesHostMirror: true }
          }
        ]
      },
      snapshot
    )()

    const after = useAppStore.getState()
    expect(readTabMapChanges(after.tabsByWorktree, before.tabsByWorktree)).toMatchObject({
      kind: 'addressed',
      workspaceIds: new Set([TARGET_WT])
    })
    expect(
      readTabMapChanges(after.unifiedTabsByWorktree, before.unifiedTabsByWorktree)
    ).toMatchObject({
      kind: 'addressed',
      workspaceIds: new Set([TARGET_WT])
    })
    expect(readRecordChanges(after.groupsByWorktree, before.groupsByWorktree)).toMatchObject({
      kind: 'addressed',
      keys: new Set([TARGET_WT])
    })
    expect(
      readRecordChanges(after.terminalLayoutsByTabId, before.terminalLayoutsByTabId)?.kind
    ).toBe('addressed')

    const projectionState = new AgentStatusProjectionState()
    projectionState.inputs = before
    const topology = stageProjectionTopology(projectionState, after, [], [])
    expect(topology.changedTabs.size).toBeLessThanOrEqual(2)

    const dirty = collectDirtyMobileSessionWorkspaces(beforeSources, makePublicationSources(after))
    expect(dirty).not.toBe('all')
    if (dirty !== 'all') {
      expect(dirty.size).toBeLessThanOrEqual(2)
    }
  })

  it('marks full-resync for authoritative bulk hydration and unannotated custom patches', () => {
    const baseTabs = { [TARGET_WT]: [makeTab({ id: 't1', worktreeId: TARGET_WT })] }
    const unannotatedNext = { ...baseTabs, [`${TEST_REPO.id}::/wt-1`]: [] }
    markHostMirrorPatchFullResync({ tabsByWorktree: baseTabs }, { tabsByWorktree: unannotatedNext })
    expect(readTabMapChanges(unannotatedNext, baseTabs)).toEqual({
      kind: 'full-resync',
      reason: 'host-mirror-frame'
    })

    const fleet = seedFleet(HOST_MIRROR_BULK_RESYNC_WORKSPACE_THRESHOLD)
    useAppStore.setState(fleet)
    const before = useAppStore.getState()
    const snapshot = makeSnapshot([makeTerminalSurface('host-bulk', 'term-bulk', 'Bulk')], {
      worktree: TARGET_WT,
      snapshotVersion: 3
    })
    const affected = Object.keys(fleet.tabsByWorktree)
    applyWebSessionTabsStorePatch(
      createWebSessionTabsSnapshotPatch(snapshot, ENV),
      {
        frames: [],
        fullInventory: {
          environmentId: ENV,
          authoritative: true,
          expectedEnvironmentConnectionGeneration: 1,
          expectedTrackingGeneration: 1,
          publishedSnapshotCount: affected.length
        }
      },
      undefined,
      false,
      affected
    )()

    expect(readTabMapChanges(useAppStore.getState().tabsByWorktree, before.tabsByWorktree)).toEqual(
      { kind: 'full-resync', reason: 'host-mirror-frame' }
    )
  })
})
