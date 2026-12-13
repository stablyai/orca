import type * as NodeUtil from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import type { RuntimeWorktreePsSummary } from '../../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  isSortedWorktreePsRows,
  markSortedWorktreePsRows,
  readWorktreePsRowToken,
  stampImmutableWorktreePsRow
} from '../../workspaces/process-listing/worktree-ps-row-identity'
import type * as SnapshotIds from './content-snapshot-id'
import {
  resolveWorktreeCatalogSnapshot,
  WorktreeCatalogRowHashes
} from './worktree-catalog-snapshot'
import { coarsenWorktreePsActivity } from './worktree-ps-coarse-activity'
import { markWorktreePsOtherClientRows } from './worktree-ps-other-client-marks'

const deepCompareCalls = vi.hoisted(() => ({ count: 0 }))
vi.mock('node:util', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeUtil>()
  return {
    ...actual,
    isDeepStrictEqual: (left: unknown, right: unknown) => {
      deepCompareCalls.count += 1
      return actual.isDeepStrictEqual(left, right)
    }
  }
})

const hashCalls = vi.hoisted(() => ({ count: 0 }))
vi.mock('./content-snapshot-id', async (importOriginal) => {
  const actual = await importOriginal<typeof SnapshotIds>()
  return {
    ...actual,
    contentSnapshotId: (serialized: string) => {
      hashCalls.count += 1
      return actual.contentSnapshotId(serialized)
    }
  }
})

function makeCatalog(count: number, extra: { truncated?: boolean } = {}) {
  return {
    ...extra,
    worktrees: Array.from({ length: count }, (_, index) => ({
      worktreeId: `repo-1::/srv/wt-${index}`,
      branch: `feature-${index}`,
      status: 'idle'
    }))
  }
}

describe('resolveWorktreeCatalogSnapshot', () => {
  it('avoids serializing and hashing on warm unchanged polls without an explicit memo', () => {
    const initial = resolveWorktreeCatalogSnapshot(makeCatalog(1_000), {
      afterSnapshotId: null,
      acceptRowDelta: true
    })
    expect('worktrees' in initial).toBe(true)

    const stringifySpy = vi.spyOn(JSON, 'stringify')
    hashCalls.count = 0
    try {
      for (let poll = 0; poll < 20; poll += 1) {
        const reply = resolveWorktreeCatalogSnapshot(makeCatalog(1_000), {
          afterSnapshotId: initial.snapshotId,
          acceptRowDelta: true
        })
        expect(reply).toEqual({ unchanged: true, snapshotId: initial.snapshotId })
      }
      expect(stringifySpy).not.toHaveBeenCalled()
      expect(hashCalls.count).toBe(0)
    } finally {
      stringifySpy.mockRestore()
    }
  })

  it('preserves identity and delta correctness across row edits, reorders, envelope changes, and in-place mutations', () => {
    const memo = new WorktreeCatalogRowHashes()
    const base = makeCatalog(4, { truncated: false })
    const first = resolveWorktreeCatalogSnapshot(
      base,
      { afterSnapshotId: null, acceptRowDelta: true },
      memo
    )

    // In-place mutation of a previously passed row must not return a false unchanged reply.
    base.worktrees[1]!.status = 'working'
    hashCalls.count = 0
    const afterMutation = resolveWorktreeCatalogSnapshot(
      base,
      { afterSnapshotId: first.snapshotId, acceptRowDelta: true },
      memo
    )
    expect('rowsFromBase' in afterMutation).toBe(true)
    if ('rowsFromBase' in afterMutation) {
      expect(afterMutation.baseSnapshotId).toBe(first.snapshotId)
      expect(afterMutation.rowsFromBase).toEqual([0, base.worktrees[1], 2, 3])
    }
    expect(hashCalls.count).toBe(2)

    // Row reorder produces an index-only delta without rehashing rows.
    const reordered = {
      truncated: false,
      worktrees: [base.worktrees[1]!, base.worktrees[0]!, base.worktrees[2]!, base.worktrees[3]!]
    }
    hashCalls.count = 0
    const afterReorder = resolveWorktreeCatalogSnapshot(
      reordered,
      { afterSnapshotId: afterMutation.snapshotId, acceptRowDelta: true },
      memo
    )
    expect('rowsFromBase' in afterReorder).toBe(true)
    if ('rowsFromBase' in afterReorder) {
      expect(afterReorder.rowsFromBase).toEqual([1, 0, 2, 3])
    }
    expect(hashCalls.count).toBe(1)

    // Envelope change changes snapshotId even when rows are identical.
    hashCalls.count = 0
    const afterEnvelopeChange = resolveWorktreeCatalogSnapshot(
      { ...reordered, truncated: true },
      { afterSnapshotId: afterReorder.snapshotId, acceptRowDelta: true },
      memo
    )
    expect('unchanged' in afterEnvelopeChange).toBe(false)
    expect(afterEnvelopeChange.snapshotId).not.toBe(afterReorder.snapshotId)
    expect('rowsFromBase' in afterEnvelopeChange).toBe(true)
    if ('rowsFromBase' in afterEnvelopeChange) {
      expect(afterEnvelopeChange.rowsFromBase).toEqual([0, 1, 2, 3])
    }
    expect(hashCalls.count).toBe(1)
  })

  it('avoids rehashing unchanged rows even when rows lack worktreeId', () => {
    const memo = new WorktreeCatalogRowHashes()
    const makeRows = () => ({
      worktrees: [
        { path: '/a', active: false },
        { path: '/b', active: true }
      ]
    })
    const first = resolveWorktreeCatalogSnapshot(makeRows(), { afterSnapshotId: null }, memo)

    hashCalls.count = 0
    const second = resolveWorktreeCatalogSnapshot(
      makeRows(),
      { afterSnapshotId: first.snapshotId },
      memo
    )
    expect(second).toEqual({ unchanged: true, snapshotId: first.snapshotId })
    expect(hashCalls.count).toBe(0)
  })

  it('skips deep comparison via rowToken across unchanged polls, envelope changes, reorders, and duplicate ids', () => {
    const memo = new WorktreeCatalogRowHashes({ rowToken: readWorktreePsRowToken })
    const active = { worktreeId: 'r::/a', status: 'working' }
    const idleA = stampImmutableWorktreePsRow({ worktreeId: 'r::/b', status: 'inactive' })
    const idleB = stampImmutableWorktreePsRow({ worktreeId: 'r::/c', status: 'inactive' })
    const twinA = stampImmutableWorktreePsRow({ worktreeId: 'r::/dup', hostId: 'local' })
    const twinB = stampImmutableWorktreePsRow({ worktreeId: 'r::/dup', hostId: 'ssh:box' })
    const first = resolveWorktreeCatalogSnapshot(
      { truncated: false, worktrees: [active, idleA, idleB, twinA, twinB] },
      { afterSnapshotId: null, acceptRowDelta: true },
      memo
    )

    // Warm unchanged poll: only the 1 unbranded active row + 1 envelope key deep-compare; 0 hashes.
    deepCompareCalls.count = 0
    hashCalls.count = 0
    const unchanged = resolveWorktreeCatalogSnapshot(
      { truncated: false, worktrees: [{ ...active }, idleA, idleB, twinA, twinB] },
      { afterSnapshotId: first.snapshotId, acceptRowDelta: true },
      memo
    )
    expect(unchanged).toEqual({ unchanged: true, snapshotId: first.snapshotId })
    expect(deepCompareCalls.count).toBe(2)
    expect(hashCalls.count).toBe(0)

    // Equal replacement row with a new immutable token refreshes rowTokens on the early-return path.
    const idleAReplaced = stampImmutableWorktreePsRow({ worktreeId: 'r::/b', status: 'inactive' })
    deepCompareCalls.count = 0
    hashCalls.count = 0
    expect(
      resolveWorktreeCatalogSnapshot(
        { truncated: false, worktrees: [{ ...active }, idleAReplaced, idleB, twinA, twinB] },
        { afterSnapshotId: first.snapshotId, acceptRowDelta: true },
        memo
      )
    ).toEqual({ unchanged: true, snapshotId: first.snapshotId })
    expect(deepCompareCalls.count).toBe(3)
    expect(hashCalls.count).toBe(0)

    deepCompareCalls.count = 0
    hashCalls.count = 0
    expect(
      resolveWorktreeCatalogSnapshot(
        { truncated: false, worktrees: [{ ...active }, idleAReplaced, idleB, twinA, twinB] },
        { afterSnapshotId: first.snapshotId, acceptRowDelta: true },
        memo
      )
    ).toEqual({ unchanged: true, snapshotId: first.snapshotId })
    expect(deepCompareCalls.count).toBe(2)
    expect(hashCalls.count).toBe(0)

    // All rows match at index (matchedPrefix === len) but envelope changes: new snapshotId, 0 row hashes.
    deepCompareCalls.count = 0
    hashCalls.count = 0
    const envChanged = resolveWorktreeCatalogSnapshot(
      { truncated: true, worktrees: [{ ...active }, idleA, idleB, twinA, twinB] },
      { afterSnapshotId: first.snapshotId, acceptRowDelta: true },
      memo
    )
    expect('rowsFromBase' in envChanged).toBe(true)
    expect(envChanged.snapshotId).not.toBe(first.snapshotId)
    expect(hashCalls.count).toBe(1)

    // Reorder uses byId token short-circuit (0 deep compares for unique branded ids); duplicate worktreeId never aliases.
    deepCompareCalls.count = 0
    hashCalls.count = 0
    const reordered = resolveWorktreeCatalogSnapshot(
      { truncated: true, worktrees: [idleB, idleA, { ...active }, twinA, twinB] },
      { afterSnapshotId: envChanged.snapshotId, acceptRowDelta: true },
      memo
    )
    expect('rowsFromBase' in reordered && reordered.rowsFromBase).toEqual([2, 1, 0, 3, 4])
    expect(hashCalls.count).toBe(1)

    // Swapping duplicate-id twins with distinct tokens never aliases twinB onto twinA.
    hashCalls.count = 0
    const swappedTwins = resolveWorktreeCatalogSnapshot(
      { truncated: true, worktrees: [idleB, idleA, { ...active }, twinB, twinA] },
      { afterSnapshotId: reordered.snapshotId, acceptRowDelta: true },
      memo
    )
    expect('rowsFromBase' in swappedTwins && swappedTwins.rowsFromBase).toEqual([0, 1, 2, 4, 3])
    expect(hashCalls.count).toBe(2)

    // Unbranded row mutated in place still busts via deep compare (undefined tokens never match).
    const mutated = { ...active, status: 'done' }
    hashCalls.count = 0
    const afterEdit = resolveWorktreeCatalogSnapshot(
      { truncated: true, worktrees: [idleB, idleA, mutated, twinB, twinA] },
      { afterSnapshotId: swappedTwins.snapshotId, acceptRowDelta: true },
      memo
    )
    expect('rowsFromBase' in afterEdit && afterEdit.rowsFromBase).toEqual([0, 1, mutated, 3, 4])
    expect(hashCalls.count).toBe(2)
  })

  it('preserves row identity on coarsen, sorts unsorted/inverted inputs, and isolates desktopOtherClient tokens', () => {
    const makeRow = (
      path: string,
      overrides: Partial<RuntimeWorktreePsSummary> = {}
    ): RuntimeWorktreePsSummary =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: coarsenWorktreePsActivity and markWorktreePsOtherClientRows read only these fields.
      ({
        worktreeId: `repo::${path}`,
        path,
        isPinned: false,
        unread: false,
        hasHostSidebarActivity: false,
        liveTerminalCount: 0,
        lastOutputAt: null,
        preview: '',
        ...overrides
      }) as unknown as RuntimeWorktreePsSummary

    // Untouched sorted rows return the exact same result and row identities without sorting.
    const rowA = stampImmutableWorktreePsRow(makeRow('/a'))
    const rowB = stampImmutableWorktreePsRow(makeRow('/b'))
    const sortedInput = {
      worktrees: markSortedWorktreePsRows([rowA, rowB]),
      totalCount: 2,
      truncated: false
    }
    const coarsenedSame = coarsenWorktreePsActivity(sortedInput)
    expect(coarsenedSame).toBe(sortedInput)
    expect(coarsenedSame.worktrees[0]).toBe(rowA)

    // Unsorted (unmarked) input is always sorted.
    const unsorted = coarsenWorktreePsActivity({
      worktrees: [rowB, rowA],
      totalCount: 2,
      truncated: false
    })
    expect(unsorted.worktrees.map((r) => r.path)).toEqual(['/a', '/b'])
    expect(isSortedWorktreePsRows(unsorted.worktrees)).toBe(true)

    // Marked sorted input whose coarsened lastOutputAt introduces an adjacent inversion re-sorts.
    const newerZ = makeRow('/z', { lastOutputAt: 60_500, preview: 'hi' })
    const olderA = makeRow('/a', { lastOutputAt: 60_100, preview: 'hi' })
    const inverted = coarsenWorktreePsActivity({
      worktrees: markSortedWorktreePsRows([newerZ, olderA]),
      totalCount: 2,
      truncated: false
    })
    expect(inverted.worktrees.map((r) => r.path)).toEqual(['/a', '/z'])
    expect(inverted.worktrees[0]!.lastOutputAt).toBe(60_000)

    // Cross-caller desktopOtherClient derives a distinct token so phone & desktop never alias.
    const foreign = stampImmutableWorktreePsRow(
      makeRow('/c', {
        creatorProvenance: { kind: 'paired-device', deviceId: 'other-phone' }
      })
    )
    const phoneMarked = markWorktreePsOtherClientRows(
      { worktrees: markSortedWorktreePsRows([foreign]), totalCount: 1, truncated: false },
      { clientKind: 'mobile', pairedDeviceParentId: undefined }
    )
    expect(isSortedWorktreePsRows(phoneMarked.worktrees)).toBe(true)
    expect(phoneMarked.worktrees[0]!.desktopOtherClient).toBe(true)
    expect(readWorktreePsRowToken(phoneMarked.worktrees[0])).toBeDefined()
    expect(readWorktreePsRowToken(phoneMarked.worktrees[0])).not.toBe(
      readWorktreePsRowToken(foreign)
    )
    const sharedMemo = new WorktreeCatalogRowHashes({ rowToken: readWorktreePsRowToken })
    const desktopSnap = resolveWorktreeCatalogSnapshot(
      { worktrees: [foreign], totalCount: 1, truncated: false },
      { afterSnapshotId: null },
      sharedMemo
    )
    const phoneSnap = resolveWorktreeCatalogSnapshot(
      phoneMarked,
      { afterSnapshotId: desktopSnap.snapshotId },
      sharedMemo
    )
    expect('unchanged' in phoneSnap).toBe(false)
    expect(phoneSnap.snapshotId).not.toBe(desktopSnap.snapshotId)
  })
})
