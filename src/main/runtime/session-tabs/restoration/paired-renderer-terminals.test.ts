import { describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { newPtyRecord } from '../../terminal/lifecycle/new-pty-record'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { PairedRendererTerminals } from './paired-renderer-terminals'

function makePty(ptyId: string, worktreeId: string): RuntimePtyWorktreeRecord {
  return {
    ...newPtyRecord({ ptyId, worktreeId, connectionId: null, wslDistro: null }, {}, null),
    connected: true
  }
}

function makeHarness(
  ptys: { pty: RuntimePtyWorktreeRecord; tabId: string; leafId: string }[],
  initialSnapshots: Record<string, RuntimeMobileSessionTabsSnapshot> = {},
  options: { rejectPtyIds?: ReadonlySet<string> } = {}
) {
  const snapshots = new Map<string, RuntimeMobileSessionTabsSnapshot>(
    Object.entries(initialSnapshots)
  )
  const ptyById = new Map(ptys.map((entry) => [entry.pty.ptyId, entry]))
  const published: { worktreeId: string; ptyId: string; tabId: string; leafId: string }[] = []

  const terminals = new PairedRendererTerminals({
    getPty: (ptyId) => ptyById.get(ptyId)?.pty,
    paneOfPty: (pty) => {
      const entry = ptyById.get(pty.ptyId)
      return entry
        ? {
            tabId: entry.tabId,
            paneKey: `${entry.tabId}:${entry.leafId}`
          }
        : { tabId: null, paneKey: null }
    },
    getSnapshot: (worktreeId) => snapshots.get(worktreeId),
    storeSnapshot: (worktreeId, snapshot) => {
      snapshots.set(worktreeId, snapshot)
    },
    publishTerminal: (worktreeId, pty, publishOptions) => {
      if (options.rejectPtyIds?.has(pty.ptyId)) {
        return
      }
      published.push({
        worktreeId,
        ptyId: pty.ptyId,
        tabId: publishOptions.tabId,
        leafId: publishOptions.leafId
      })
      const current = snapshots.get(worktreeId)
      if (!current) {
        return
      }
      snapshots.set(worktreeId, {
        ...current,
        tabs: [
          ...current.tabs,
          {
            type: 'terminal',
            id: `${publishOptions.tabId}::${publishOptions.leafId}`,
            parentTabId: publishOptions.tabId,
            leafId: publishOptions.leafId,
            ptyId: pty.ptyId,
            title: 'Terminal',
            isActive: false
          }
        ]
      })
    }
  })

  for (const entry of ptys) {
    terminals.setOwned(entry.pty.ptyId, true)
  }

  return { terminals, snapshots, published }
}

const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'
const LEAF_E = '33333333-3333-4333-8333-333333333333'
const LEAF_R = '44444444-4444-4444-8444-444444444444'

describe('PairedRendererTerminals.restoreLive', () => {
  it('restores every live terminal in a workspace whose snapshot is missing under missingSnapshotOnly', () => {
    const harness = makeHarness([
      { pty: makePty('pty-1', 'wt-a'), tabId: 'tab-1', leafId: LEAF_1 },
      { pty: makePty('pty-2', 'wt-a'), tabId: 'tab-2', leafId: LEAF_2 },
      { pty: makePty('pty-3', 'wt-a'), tabId: 'tab-2', leafId: LEAF_2 }
    ])

    harness.terminals.restoreLive(null, { missingSnapshotOnly: true, notify: false })

    expect(harness.published).toEqual([
      { worktreeId: 'wt-a', ptyId: 'pty-1', tabId: 'tab-1', leafId: LEAF_1 },
      { worktreeId: 'wt-a', ptyId: 'pty-2', tabId: 'tab-2', leafId: LEAF_2 }
    ])
    expect(harness.snapshots.get('wt-a')?.tabs.map((tab) => tab.id)).toEqual([
      `tab-1::${LEAF_1}`,
      `tab-2::${LEAF_2}`
    ])
  })

  it('skips workspaces that already had a snapshot while restoring all terminals in missing workspaces', () => {
    const existingSnapshot: RuntimeMobileSessionTabsSnapshot = {
      worktree: 'wt-existing',
      publicationEpoch: 'renderer:1',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: null,
      activeTabType: null,
      tabGroups: [],
      tabs: []
    }
    const harness = makeHarness(
      [
        { pty: makePty('pty-existing', 'wt-existing'), tabId: 'tab-e', leafId: LEAF_E },
        { pty: makePty('pty-rejected', 'wt-missing'), tabId: 'tab-r', leafId: LEAF_R },
        { pty: makePty('pty-live-1', 'wt-missing'), tabId: 'tab-1', leafId: LEAF_1 },
        { pty: makePty('pty-live-2', 'wt-missing'), tabId: 'tab-2', leafId: LEAF_2 }
      ],
      { 'wt-existing': existingSnapshot },
      { rejectPtyIds: new Set(['pty-rejected']) }
    )

    harness.terminals.restoreLive(null, { missingSnapshotOnly: true, notify: false })

    expect(harness.published).toEqual([
      { worktreeId: 'wt-missing', ptyId: 'pty-live-1', tabId: 'tab-1', leafId: LEAF_1 },
      { worktreeId: 'wt-missing', ptyId: 'pty-live-2', tabId: 'tab-2', leafId: LEAF_2 }
    ])
    expect(harness.snapshots.get('wt-existing')).toBe(existingSnapshot)
  })
})
