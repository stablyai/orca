import { describe, expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  isVersionOnlySnapshotBump,
  MobileSessionSnapshotsByWorktree
} from './mobile-session-snapshots-by-worktree'

function baseSnapshot(
  overrides: Partial<RuntimeMobileSessionTabsSnapshot> = {}
): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree: 'repo::/wt-1',
    worktreeInstanceId: 'inst-1',
    publicationEpoch: 'epoch-1',
    snapshotVersion: 1,
    activeGroupId: 'grp-1',
    activeTabId: 'tab-1',
    activeTabType: 'terminal',
    tabGroups: [{ id: 'grp-1', tabOrder: ['tab-1'], activeTabId: 'tab-1' }],
    tabGroupLayout: { type: 'leaf', groupId: 'grp-1' },
    retiredTerminalSurfaces: [],
    browserPageInventory: [],
    tabs: [
      {
        id: 'tab-1',
        type: 'terminal',
        leafId: 'leaf-1',
        parentTabId: 'tab-1',
        ptyId: 'pty-1',
        title: 'zsh',
        isActive: true
      }
    ],
    ...overrides
  }
}

describe('isVersionOnlySnapshotBump exhaustive field table (H6)', () => {
  it('treats snapshotVersion-only changes as version-only and detects changes in every content field', () => {
    const prev = baseSnapshot()
    const versionOnly = { ...prev, snapshotVersion: prev.snapshotVersion + 1 }
    expect(isVersionOnlySnapshotBump(prev, versionOnly)).toBe(true)
    expect(isVersionOnlySnapshotBump(undefined, prev)).toBe(false)

    const contentMutations: Partial<RuntimeMobileSessionTabsSnapshot>[] = [
      { worktree: 'repo::/wt-2' },
      { worktreeInstanceId: 'inst-2' },
      { publicationEpoch: 'epoch-2' },
      { activeGroupId: 'grp-2' },
      { activeTabId: 'tab-2' },
      { activeTabType: 'editor' as RuntimeMobileSessionTabsSnapshot['activeTabType'] },
      { tabGroups: [...(prev.tabGroups ?? [])] },
      { tabGroupLayout: null },
      { retiredTerminalSurfaces: [] },
      { browserPageInventory: [] },
      { tabs: [...prev.tabs] }
    ]

    for (const mutation of contentMutations) {
      expect(isVersionOnlySnapshotBump(prev, { ...prev, ...mutation })).toBe(false)
    }
  })

  it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
    'publishes content-field changes to contentChanges while skipping version-only bumps',
    () => {
      const map = new MobileSessionSnapshotsByWorktree()
      const first = baseSnapshot()
      map.set(first.worktree, first)
      const cursor = map.contentChangeCursor

      // Version-only bump does not advance contentChanges.
      map.set(first.worktree, { ...first, snapshotVersion: 2 })
      expect(map.changedContentWorktreesSince(cursor)).toEqual(new Set())

      // Changing browserPageInventory reference advances contentChanges.
      map.set(first.worktree, { ...first, snapshotVersion: 3, browserPageInventory: [] })
      expect(map.changedContentWorktreesSince(cursor)).toEqual(new Set([first.worktree]))
    }
  )
})
