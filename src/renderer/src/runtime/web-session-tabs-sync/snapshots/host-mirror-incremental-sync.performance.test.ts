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
  makeState,
  NOW,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import {
  applyWebSessionTabsSnapshotOperations,
  applyWebSessionTabsSnapshots,
  createWebSessionTabsSnapshotPatch
} from './snapshot-api'
import { applyWebSessionTabsStorePatch } from './store-patch'
import { setFrameDrawnServerWorkspaces } from '../frame-drawn/frame-drawn-server-workspace-set'
import { VISIBILITY_INVENTORY_REMOVAL_EPOCH, type WebSessionTabsSyncState } from '../state'
import type { AppState } from '@/store/types'
import type { RuntimeMobileSessionTabsRemovedResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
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
  it('incremental applyWebSessionTabsStorePatch keeps workspace and tab-keyed records addressed so mobile-dirty stays O(1)', () => {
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
    // Tab maps stay full-resync on host frames (STA-20004); workspace and tab-keyed records stay addressed.
    for (const field of ['tabsByWorktree', 'unifiedTabsByWorktree'] as const) {
      expect(readTabMapChanges(after[field], before[field])).toEqual({
        kind: 'full-resync',
        reason: 'host-mirror-frame'
      })
    }
    expect(readRecordChanges(after.groupsByWorktree, before.groupsByWorktree)).toMatchObject({
      kind: 'addressed',
      keys: new Set([TARGET_WT])
    })
    expect(
      readRecordChanges(after.terminalLayoutsByTabId, before.terminalLayoutsByTabId)?.kind
    ).toBe('addressed')

    const dirty = collectDirtyMobileSessionWorkspaces(beforeSources, makePublicationSources(after))
    expect(dirty).not.toBe('all')
    if (dirty !== 'all') {
      expect(dirty.size).toBeLessThanOrEqual(2)
    }
  })

  it('applies changing, repeated and sender-only removal messages without enumerating the root state', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const hostKey = `runtime:${ENV}`
    const wtA = `${TEST_REPO.id}::/wt-a`
    const wtB = `${TEST_REPO.id}::/wt-b`
    const wtRemoved = `${TEST_REPO.id}::/wt-removed`
    const wtFrameDrawnRemoved = `${TEST_REPO.id}::/wt-frame-drawn-removed`
    const senderPublication = {
      associations: [],
      principals: [],
      attachments: [],
      revision: { epoch: 'sender-epoch', revision: 1 }
    }
    const makeRemovalSnapshot = (worktree: string): RuntimeMobileSessionTabsRemovedResult => ({
      worktree,
      publicationEpoch: VISIBILITY_INVENTORY_REMOVAL_EPOCH,
      snapshotVersion: 0,
      removed: true,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabs: []
    })
    const wrapRoot = (base: WebSessionTabsSyncState) => {
      let scans = 0
      const state = new Proxy(base, {
        ownKeys(target) {
          scans += 1
          return Reflect.ownKeys(target)
        }
      })
      return { state, getScans: () => scans }
    }

    try {
      const baseSnapshots = makeState({
        activeWorktreeId: wtA,
        activeTabTypeByWorktree: { [wtRemoved]: 'terminal' },
        agentSenderPublicationsByHost: {
          [hostKey]: {
            [wtRemoved]: senderPublication,
            [wtFrameDrawnRemoved]: senderPublication
          }
        }
      })
      const snapshotA = makeSnapshot([makeTerminalSurface('host-tab-a', 'term-a', 'Shell A')], {
        worktree: wtA,
        snapshotVersion: 1
      })

      const wrappedFirst = wrapRoot(baseSnapshots)
      const firstPatch = applyWebSessionTabsSnapshots(wrappedFirst.state, [snapshotA], ENV, NOW)
      expect(wrappedFirst.getScans()).toBe(0)
      expect(firstPatch).not.toBe(wrappedFirst.state)

      const updatedSnapshots: WebSessionTabsSyncState = { ...baseSnapshots, ...firstPatch }
      const wrappedRepeat = wrapRoot(updatedSnapshots)
      const repeatPatch = applyWebSessionTabsSnapshots(wrappedRepeat.state, [snapshotA], ENV, NOW)
      expect(repeatPatch).toBe(wrappedRepeat.state)
      expect(wrappedRepeat.getScans()).toBe(0)

      const wrappedRemoval = wrapRoot(updatedSnapshots)
      const removalPatch = applyWebSessionTabsSnapshots(
        wrappedRemoval.state,
        [makeRemovalSnapshot(wtRemoved)],
        ENV,
        NOW
      )
      expect(wrappedRemoval.getScans()).toBe(0)
      expect(removalPatch).not.toBe(wrappedRemoval.state)
      expect(Object.keys(removalPatch)).toEqual(['agentSenderPublicationsByHost'])
      expect(removalPatch.agentSenderPublicationsByHost?.[hostKey]?.[wtRemoved]).toBeUndefined()

      setFrameDrawnServerWorkspaces(ENV, new Set([wtFrameDrawnRemoved]))
      const wrappedFrameDrawnRemoval = wrapRoot(updatedSnapshots)
      const frameDrawnRemovalPatch = applyWebSessionTabsSnapshots(
        wrappedFrameDrawnRemoval.state,
        [makeRemovalSnapshot(wtFrameDrawnRemoved)],
        ENV,
        NOW
      )
      expect(wrappedFrameDrawnRemoval.getScans()).toBe(0)
      expect(frameDrawnRemovalPatch).not.toBe(wrappedFrameDrawnRemoval.state)
      expect(Object.keys(frameDrawnRemovalPatch)).toEqual(['agentSenderPublicationsByHost'])
      expect(
        frameDrawnRemovalPatch.agentSenderPublicationsByHost?.[hostKey]?.[wtFrameDrawnRemoved]
      ).toBeUndefined()
      setFrameDrawnServerWorkspaces(ENV, new Set())

      const baseOps = makeState({
        activeWorktreeId: wtB,
        activeTabTypeByWorktree: { [wtRemoved]: 'terminal' },
        agentSenderPublicationsByHost: {
          [hostKey]: { [wtRemoved]: senderPublication }
        }
      })
      const snapshotB = makeSnapshot([makeTerminalSurface('host-tab-b', 'term-b', 'Shell B')], {
        worktree: wtB,
        snapshotVersion: 1
      })
      const accepted = { apply: true as const, settlesHostMirror: true as const }

      const wrappedOpFirst = wrapRoot(baseOps)
      const opFirstPatch = applyWebSessionTabsSnapshotOperations(wrappedOpFirst.state, [
        { environmentId: ENV, snapshot: snapshotB, decision: accepted }
      ])
      expect(wrappedOpFirst.getScans()).toBe(0)
      expect(opFirstPatch).not.toBe(wrappedOpFirst.state)

      const updatedOps: WebSessionTabsSyncState = { ...baseOps, ...opFirstPatch }
      const wrappedOpRepeat = wrapRoot(updatedOps)
      const opRepeatPatch = applyWebSessionTabsSnapshotOperations(wrappedOpRepeat.state, [
        { environmentId: ENV, snapshot: snapshotB, decision: accepted }
      ])
      expect(opRepeatPatch).toBe(wrappedOpRepeat.state)
      expect(wrappedOpRepeat.getScans()).toBe(0)

      const wrappedOpRemoval = wrapRoot(updatedOps)
      const opRemovalPatch = applyWebSessionTabsSnapshotOperations(wrappedOpRemoval.state, [
        { environmentId: ENV, snapshot: makeRemovalSnapshot(wtRemoved), decision: accepted }
      ])
      expect(wrappedOpRemoval.getScans()).toBe(0)
      expect(opRemovalPatch).not.toBe(wrappedOpRemoval.state)
      expect(Object.keys(opRemovalPatch)).toEqual(['agentSenderPublicationsByHost'])
      expect(opRemovalPatch.agentSenderPublicationsByHost?.[hostKey]?.[wtRemoved]).toBeUndefined()
    } finally {
      setFrameDrawnServerWorkspaces(ENV, new Set())
      vi.useRealTimers()
    }
  })

  it('keeps dependent sequential updates (A1, B, A2) in one batch isolated from the original base', () => {
    const wtA = `${TEST_REPO.id}::/wt-batch-a`
    const wtB = `${TEST_REPO.id}::/wt-batch-b`
    const base = makeState({ activeWorktreeId: wtA })
    const makeAgentSurface = (parentTabId: string, terminal: string, title: string) => ({
      ...makeTerminalSurface(parentTabId, terminal, title),
      launchAgent: 'claude' as const,
      agentStatus: {
        state: 'working' as const,
        prompt: 'p',
        updatedAt: NOW,
        stateStartedAt: NOW,
        agentType: 'claude',
        paneKey: 'x',
        stateHistory: []
      }
    })
    const makeFileTab = (id: string) => ({
      id,
      type: 'file' as const,
      title: id,
      isActive: false,
      filePath: `/w/${id}.ts`,
      relativePath: `${id}.ts`,
      language: 'typescript',
      isDirty: false,
      mode: 'edit' as const
    })

    const snapA1 = makeSnapshot(
      [makeAgentSurface('host-tab-x', 'term-x', 'Shell X'), makeFileTab('file-x')],
      {
        worktree: wtA,
        snapshotVersion: 1
      }
    )
    const snapB = makeSnapshot(
      [makeAgentSurface('host-tab-y', 'term-y', 'Shell Y'), makeFileTab('file-y')],
      {
        worktree: wtB,
        snapshotVersion: 1
      }
    )
    const snapA2 = makeSnapshot(
      [makeAgentSurface('host-tab-z', 'term-z', 'Shell Z'), makeFileTab('file-z')],
      {
        worktree: wtA,
        snapshotVersion: 2
      }
    )

    const patch = applyWebSessionTabsSnapshots(base, [snapA1, snapB, snapA2], ENV, NOW, new Set())
    expect(patch).not.toBe(base)

    expect(patch.tabsByWorktree?.[wtA]?.map((tab) => tab.id)).toEqual(['web-terminal-host-tab-z'])
    expect(patch.tabsByWorktree?.[wtB]?.map((tab) => tab.id)).toEqual(['web-terminal-host-tab-y'])
    expect(patch.groupsByWorktree?.[wtA]).toEqual([
      {
        id: 'host-group-1',
        worktreeId: wtA,
        activeTabId: 'web-terminal-host-tab-z',
        tabOrder: ['web-terminal-host-tab-z', 'file-z'],
        recentTabIds: ['web-terminal-host-tab-z']
      }
    ])
    expect(patch.groupsByWorktree?.[wtB]).toEqual([
      {
        id: 'host-group-1',
        worktreeId: wtB,
        activeTabId: 'web-terminal-host-tab-y',
        tabOrder: ['web-terminal-host-tab-y', 'file-y'],
        recentTabIds: ['web-terminal-host-tab-y']
      }
    ])
    expect(patch.ptyIdsByTabId).toEqual({
      'web-terminal-host-tab-y': ['remote:web-env-1@@term-y'],
      'web-terminal-host-tab-z': ['remote:web-env-1@@term-z']
    })
    expect(patch.terminalLayoutsByTabId?.['web-terminal-host-tab-x']).toBeUndefined()
    expect(patch.terminalLayoutsByTabId?.['web-terminal-host-tab-y']?.ptyIdsByLeafId).toEqual({
      [LEAF_ID]: 'remote:web-env-1@@term-y'
    })
    expect(patch.terminalLayoutsByTabId?.['web-terminal-host-tab-z']?.ptyIdsByLeafId).toEqual({
      [LEAF_ID]: 'remote:web-env-1@@term-z'
    })
    expect([...(patch.agentStatusByPaneKey?.keys() ?? [])].sort()).toEqual([
      `web-terminal-host-tab-y:${LEAF_ID}`,
      `web-terminal-host-tab-z:${LEAF_ID}`
    ])
    expect((patch.openFiles ?? []).map((file) => file.worktreeId).sort()).toEqual([wtA, wtB].sort())

    // Original base must remain untouched.
    expect(base.tabsByWorktree).toEqual({})
    expect(base.groupsByWorktree).toEqual({})
    expect(base.ptyIdsByTabId).toEqual({})
    expect(base.terminalLayoutsByTabId).toEqual({})
    expect(base.agentStatusByPaneKey.size).toBe(0)
    expect(base.openFiles).toEqual([])
  })
})
