// Perf contract (scale-audit Flow 1 — repo-removal): under ORCA_LAYOUT_OWNER_IS_MAIN, runtime.leaves
// and MainTerminalSurfaces.leaves hold all ~7,500 persisted leaves across all 8 partitions, >99% with
// ptyId === null. During repo removal (~250 worktrees), collectWorktreePtyIds previously evaluated
// ptyFiledIn(leaf.worktreeId, ...) (normalizing paths) before checking leaf.ptyId, causing ~1.87M
// path normalizations and a 2,282 ms main-thread freeze.
// collectWorktreePtyIds must skip null-ptyId leaves without reading/comparing worktreeId, and
// MainSurfacePublisher.boundLeaves() must return only bound leaves (ptyId !== null).

import { describe, expect, it } from 'vitest'
import { collectWorktreePtyIds, type WorktreePtyCollectionRecord } from './worktree-pty-collection'
import type { MainTerminalSurfaces } from '../surface/terminal-surface-index'
import { mainBoundLeaves } from '../surface/pty-pane-query'

function makePty(ptyId: string, worktreeId: string): WorktreePtyCollectionRecord {
  return {
    ptyId,
    worktreeId,
    connectionId: null,
    connected: true
  }
}

describe('worktree-pty-collection scale contract (repo-removal)', () => {
  it('skips null-ptyId leaves without reading worktreeId across 250 worktrees x 7,500 leaves', () => {
    const worktreeIds: string[] = []
    for (let w = 0; w < 250; w++) {
      worktreeIds.push(`repo-002::/Users/dev/worktrees/repo-002/wt-${w}`)
    }
    let unboundWorktreeReads = 0
    const leaves: { worktreeId: string; ptyId: string | null }[] = []
    const ptysById = new Map<string, WorktreePtyCollectionRecord>()

    for (let i = 0; i < 7_500; i++) {
      const wt = worktreeIds[i % worktreeIds.length]!
      if (i < 5) {
        const ptyId = `pty-${i}`
        leaves.push({ worktreeId: wt, ptyId })
        ptysById.set(ptyId, makePty(ptyId, wt))
      } else {
        leaves.push({
          ptyId: null,
          get worktreeId() {
            unboundWorktreeReads++
            return wt
          }
        })
      }
    }

    const foundAll = new Set<string>()
    for (const wt of worktreeIds) {
      const ids = collectWorktreePtyIds(
        leaves,
        ptysById,
        wt,
        { resolvedConnectionId: null },
        'every'
      )
      for (const id of ids) {
        foundAll.add(id)
      }
    }

    // Before fix: unboundWorktreeReads === 250 * 7,495 = 1,873,750 (~2.28 s freeze).
    expect(unboundWorktreeReads).toBe(0)
    expect([...foundAll].sort()).toEqual(['pty-0', 'pty-1', 'pty-2', 'pty-3', 'pty-4'])
  })

  it('mainBoundLeaves returns only leaves with non-null ptyId and matches full-filter oracle', () => {
    const leaves: MainTerminalSurfaces['leaves'] = []
    for (let i = 0; i < 7_500; i++) {
      leaves.push({
        worktreeId: `repo-002::/fleet/wt-${i % 250}`,
        tabId: `tab-${i}`,
        leafId: `${i.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`,
        ptyId: i % 1500 === 0 ? `pty-${i}` : null,
        paneRuntimeId: -1,
        paneTitle: null
      })
    }
    const surfaces: MainTerminalSurfaces = {
      tabs: [],
      leaves,
      worktreeIds: new Set(),
      paneFacts: new Map()
    }

    const bound = mainBoundLeaves(surfaces)
    const oracle = surfaces.leaves.filter((leaf) => leaf.ptyId !== null)
    expect(bound).toEqual(oracle)
    expect(bound.length).toBe(5)
    // Cached per surfaces reference
    expect(mainBoundLeaves(surfaces)).toBe(bound)
  })
})
