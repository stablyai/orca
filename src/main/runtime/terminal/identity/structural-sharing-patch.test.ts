// Invariant tests for Fix A: structural sharing in leaf/tab/surface maps and oracle parity.

import { describe, expect, it, vi } from 'vitest'
import type {
  RuntimeSyncedLeaf,
  RuntimeSyncedTab
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeLeafRecord } from '../records/runtime-terminal-state-records'
import { runtimeLeafKey } from '../records/runtime-leaf-record-projection'
import { EMPTY_TAIL_LINE_RING, EMPTY_TRANSCRIPT_LINE_RING } from '../output/tail/terminal-line-ring'
import { buildPatchedLeaves, buildReplacedLeaves } from './leaf-record-patch'
import { buildReplacedSyncedTabs, patchSyncedTabs } from './synced-tab-equality'
import { WorkspacePartitionedMap } from './workspace-partitioned-map'
import {
  assembleWorkspaceSurfaces,
  type WorkspaceSurfaces
} from '../surface/terminal-surface-workspaces'
import { replaceWorkspaceSurfaces } from '../surface/terminal-surface-splice'
import { mainBoundLeaves } from '../surface/pty-pane-query'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

function asPartitioned<V>(
  map: ReadonlyMap<string, V> | null | undefined
): WorkspacePartitionedMap<V> {
  if (!(map instanceof WorkspacePartitionedMap)) {
    throw new Error('Expected WorkspacePartitionedMap')
  }
  return map
}

function makeLeafRecord(
  worktreeId: string,
  tabId: string,
  leafId: string,
  ptyId: string | null = null
): RuntimeLeafRecord {
  return {
    tabId,
    worktreeId,
    leafId,
    paneRuntimeId: -1,
    ptyId,
    ptyGeneration: 1,
    connected: ptyId !== null,
    writable: ptyId !== null,
    paneTitle: null,
    title: 'zsh',
    parked: true,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailPreview: '',
    waitBlockedAt: null,
    lastOutputAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastOscTitle: null,
    lastOscTitleAt: null,
    paneTitleUpdatedAt: null
  }
}

function makeSyncedTab(worktreeId: string, tabId: string, leafId: string): RuntimeSyncedTab {
  return {
    tabId,
    worktreeId,
    title: 'zsh',
    activeLeafId: leafId,
    layout: { type: 'leaf', leafId }
  }
}

function makeSyncedLeaf(
  worktreeId: string,
  tabId: string,
  leafId: string,
  ptyId: string | null = null
): RuntimeSyncedLeaf {
  return {
    tabId,
    worktreeId,
    leafId,
    paneRuntimeId: -1,
    ptyId,
    title: 'zsh',
    parked: true
  }
}

describe('structural sharing for leaf, tab, and surface maps', () => {
  it('copies only the changed workspace bucket across split, reorder, and close while preserving unchanged workspace identity and oracle equality', () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      const ownedLeaves = new WeakMap<RuntimeLeafRecord, RuntimeLeafRecord>()
      const candidates = new Map<string, string>()
      const initialInputs = new Map<string, RuntimeLeafRecord>()
      const workspaceCount = 20

      for (let i = 0; i < workspaceCount; i++) {
        const ws = `ws-${i}`
        const tabId = `tab-${i}`
        const leafA = makeLeafRecord(ws, tabId, `leaf-${i}-a`, i === 5 ? 'pty-5' : null)
        const leafB = makeLeafRecord(ws, tabId, `leaf-${i}-b`, null)
        initialInputs.set(runtimeLeafKey(tabId, leafA.leafId), leafA)
        initialInputs.set(runtimeLeafKey(tabId, leafB.leafId), leafB)
      }

      const replaced = buildReplacedLeaves(initialInputs, new Map(), ownedLeaves, false, candidates)
      expect(replaced).not.toBeNull()
      const baseMap = replaced!.next
      const basePartitioned = asPartitioned(baseMap)

      const snapshotBuckets = new Map<string, ReadonlyMap<string, RuntimeLeafRecord>>()
      for (let i = 0; i < workspaceCount; i++) {
        snapshotBuckets.set(`ws-${i}`, basePartitioned.bucketEntries(`ws-${i}`)!)
      }

      // 1. Split pane in ws-0 (adds leaf-0-c after leaf-0-a, before leaf-0-b)
      const splitLeaf = makeLeafRecord('ws-0', 'tab-0', 'leaf-0-c', null)
      const splitKey = runtimeLeafKey('tab-0', 'leaf-0-c')
      const canonicalAfterSplit = [
        { tabId: 'tab-0', leafId: 'leaf-0-a' },
        { tabId: 'tab-0', leafId: 'leaf-0-c' },
        { tabId: 'tab-0', leafId: 'leaf-0-b' },
        ...[...baseMap.values()]
          .filter((l) => l.worktreeId !== 'ws-0')
          .map((l) => ({ tabId: l.tabId, leafId: l.leafId }))
      ]
      const afterSplit = buildPatchedLeaves(
        baseMap,
        new Map([[splitKey, splitLeaf]]),
        [],
        ownedLeaves,
        candidates,
        () => canonicalAfterSplit,
        {
          worktreeId: 'ws-0',
          orderedKeys: [
            runtimeLeafKey('tab-0', 'leaf-0-a'),
            splitKey,
            runtimeLeafKey('tab-0', 'leaf-0-b')
          ]
        }
      )
      expect(afterSplit).not.toBeNull()
      expect(afterSplit).not.toBe(baseMap)
      const splitPartitioned = asPartitioned(afterSplit)

      // Changed workspace got a new bucket; every unchanged workspace kept exact Map identity.
      expect(splitPartitioned.bucketEntries('ws-0')).not.toBe(snapshotBuckets.get('ws-0'))
      for (let i = 1; i < workspaceCount; i++) {
        expect(splitPartitioned.bucketEntries(`ws-${i}`)).toBe(snapshotBuckets.get(`ws-${i}`))
      }
      // Historical snapshot remains immutable.
      expect(baseMap.has(splitKey)).toBe(false)
      expect(baseMap.size).toBe(40)
      expect(afterSplit!.size).toBe(41)

      // 2. Reorder panes in ws-0 (leaf-0-b, leaf-0-c, leaf-0-a)
      const canonicalAfterReorder = [
        { tabId: 'tab-0', leafId: 'leaf-0-b' },
        { tabId: 'tab-0', leafId: 'leaf-0-c' },
        { tabId: 'tab-0', leafId: 'leaf-0-a' },
        ...[...baseMap.values()]
          .filter((l) => l.worktreeId !== 'ws-0')
          .map((l) => ({ tabId: l.tabId, leafId: l.leafId }))
      ]
      const afterReorder = asPartitioned(
        buildPatchedLeaves(
          afterSplit!,
          new Map(),
          [],
          ownedLeaves,
          candidates,
          () => canonicalAfterReorder,
          {
            worktreeId: 'ws-0',
            orderedKeys: [
              runtimeLeafKey('tab-0', 'leaf-0-b'),
              splitKey,
              runtimeLeafKey('tab-0', 'leaf-0-a')
            ]
          }
        )
      )
      expect([...afterReorder.keys()].slice(0, 3)).toEqual([
        runtimeLeafKey('tab-0', 'leaf-0-b'),
        splitKey,
        runtimeLeafKey('tab-0', 'leaf-0-a')
      ])
      for (let i = 1; i < workspaceCount; i++) {
        expect(afterReorder.bucketEntries(`ws-${i}`)).toBe(snapshotBuckets.get(`ws-${i}`))
      }

      // 3. Close split pane in ws-0
      const canonicalAfterClose = [
        { tabId: 'tab-0', leafId: 'leaf-0-b' },
        { tabId: 'tab-0', leafId: 'leaf-0-a' },
        ...[...baseMap.values()]
          .filter((l) => l.worktreeId !== 'ws-0')
          .map((l) => ({ tabId: l.tabId, leafId: l.leafId }))
      ]
      const afterClose = asPartitioned(
        buildPatchedLeaves(
          afterReorder,
          new Map(),
          [splitKey],
          ownedLeaves,
          candidates,
          () => canonicalAfterClose,
          {
            worktreeId: 'ws-0',
            orderedKeys: [runtimeLeafKey('tab-0', 'leaf-0-b'), runtimeLeafKey('tab-0', 'leaf-0-a')]
          }
        )
      )
      expect(afterClose.has(splitKey)).toBe(false)
      expect(afterClose.size).toBe(40)
      for (let i = 1; i < workspaceCount; i++) {
        expect(afterClose.bucketEntries(`ws-${i}`)).toBe(snapshotBuckets.get(`ws-${i}`))
      }
      // Order keys reflect canonical positions without scanning the whole map.
      expect(afterClose.orderKeyOf(runtimeLeafKey('tab-0', 'leaf-0-b'))).toEqual({
        slot: 0,
        index: 0
      })
      expect(afterClose.orderKeyOf(runtimeLeafKey('tab-0', 'leaf-0-a'))).toEqual({
        slot: 0,
        index: 1
      })
      expect(afterClose.orderKeyOf(runtimeLeafKey('tab-5', 'leaf-5-a'))).toEqual({
        slot: 5,
        index: 0
      })
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })

  it('preserves unchanged workspace bucket identity in patchSyncedTabs and replaceWorkspaceSurfaces paneFacts', () => {
    const prevOracle = process.env.ORCA_LAYOUT_CACHE_ORACLE
    process.env.ORCA_LAYOUT_CACHE_ORACLE = '1'
    try {
      const tabs: RuntimeSyncedTab[] = []
      const shares: WorkspaceSurfaces[] = []
      for (let i = 0; i < 12; i++) {
        const ws = `ws-${i}`
        const tab1 = makeSyncedTab(ws, `t-${i}-1`, `l-${i}-1`)
        const tab2 = makeSyncedTab(ws, `t-${i}-2`, `l-${i}-2`)
        tabs.push(tab1, tab2)
        const leaf1 = makeSyncedLeaf(ws, `t-${i}-1`, `l-${i}-1`, i === 3 ? 'pty-3' : null)
        const leaf2 = makeSyncedLeaf(ws, `t-${i}-2`, `l-${i}-2`, null)
        shares.push({
          worktreeId: ws,
          tabs: [tab1, tab2],
          leaves: [leaf1, leaf2],
          paneFacts: [
            [`t-${i}-1::l-${i}-1`, { binding: i === 3 ? 'pty-3' : '', sleeping: false }],
            [`t-${i}-2::l-${i}-2`, { binding: '', sleeping: false }]
          ]
        })
      }

      // Tabs structural sharing
      const copied = new WeakMap<RuntimeSyncedTab, Readonly<RuntimeSyncedTab>>()
      const baseTabs = asPartitioned(buildReplacedSyncedTabs(new Map(), tabs, copied))
      const ws1TabsBefore = baseTabs.bucketEntries('ws-1')
      const ws7TabsBefore = baseTabs.bucketEntries('ws-7')

      const reorderedCanonical = [tabs[1]!, tabs[0]!, ...tabs.slice(2)]
      const afterTabReorder = asPartitioned(
        patchSyncedTabs(baseTabs, [], [], copied, () => reorderedCanonical, {
          worktreeId: 'ws-0',
          orderedTabIds: ['t-0-2', 't-0-1']
        })
      )
      expect([...afterTabReorder.keys()].slice(0, 2)).toEqual(['t-0-2', 't-0-1'])
      expect(afterTabReorder.bucketEntries('ws-1')).toBe(ws1TabsBefore)
      expect(afterTabReorder.bucketEntries('ws-7')).toBe(ws7TabsBefore)

      // Surface paneFacts structural sharing + incremental boundLeaves
      const assembled = assembleWorkspaceSurfaces(shares)
      const baseFacts = asPartitioned(assembled.paneFacts)
      const slot3FactsBefore = baseFacts.bucketEntries('3')
      const slot11FactsBefore = baseFacts.bucketEntries('11')

      // Split in slot 0 adds a 3rd pane (samePaneKeys === false!)
      const newLeaf3 = makeSyncedLeaf('ws-0', 't-0-1', 'l-0-3', null)
      const newShare0: WorkspaceSurfaces = {
        ...shares[0]!,
        leaves: [...shares[0]!.leaves, newLeaf3],
        paneFacts: [...shares[0]!.paneFacts, ['t-0-1::l-0-3', { binding: '', sleeping: false }]]
      }
      const nextShares = [...shares]
      nextShares[0] = newShare0
      const spliced = replaceWorkspaceSurfaces(
        assembled,
        shares,
        nextShares,
        0,
        shares[0]!,
        newShare0
      )
      const splicedFacts = asPartitioned(spliced.paneFacts)

      expect(splicedFacts.get('t-0-1::l-0-3')).toEqual({ binding: '', sleeping: false })
      expect(splicedFacts.bucketEntries('0')).not.toBe(baseFacts.bucketEntries('0'))
      expect(splicedFacts.bucketEntries('3')).toBe(slot3FactsBefore)
      expect(splicedFacts.bucketEntries('11')).toBe(slot11FactsBefore)
      // Bound leaves stays exact and O(1) without flattening leaves.
      expect(mainBoundLeaves(spliced).map((l) => l.ptyId)).toEqual(['pty-3'])
      expect(spliced.leaves).toHaveLength(25)
    } finally {
      if (prevOracle === undefined) {
        delete process.env.ORCA_LAYOUT_CACHE_ORACLE
      } else {
        process.env.ORCA_LAYOUT_CACHE_ORACLE = prevOracle
      }
    }
  })

  it('keeps older WorkspacePartitionedMap snapshots readable across long patch chains', () => {
    let map = WorkspacePartitionedMap.fromEntries(
      [
        ['ws-0::a', { ws: 'ws-0', v: 0 }],
        ['ws-1::a', { ws: 'ws-1', v: 1 }]
      ],
      (_k, item) => item.ws
    )
    const snap0 = map
    const ws1Bucket0 = snap0.bucketEntries('ws-1')
    for (let step = 1; step <= 25; step++) {
      map = map.patchBuckets(new Map([['ws-0', new Map([['ws-0::a', { ws: 'ws-0', v: step }]])]]))
    }
    expect(map.get('ws-0::a')).toEqual({ ws: 'ws-0', v: 25 })
    expect(map.bucketEntries('ws-1')).toBe(ws1Bucket0)
    // snap0 survived 25 patches untouched.
    expect(snap0.get('ws-0::a')).toEqual({ ws: 'ws-0', v: 0 })
    expect(snap0.size).toBe(2)
    expect([...snap0.entries()]).toEqual([
      ['ws-0::a', { ws: 'ws-0', v: 0 }],
      ['ws-1::a', { ws: 'ws-1', v: 1 }]
    ])
  })
})
