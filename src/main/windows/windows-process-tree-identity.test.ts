import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WindowsProcessIdentityRow } from './windows-process-table'

const table = vi.hoisted((): { rows: WindowsProcessIdentityRow[] | null } => ({ rows: [] }))

vi.mock('./windows-process-table', () => ({
  readWindowsProcessCreationTime: (pid: number) =>
    table.rows?.find((row) => row.pid === pid)?.creationTimeMs ?? null,
  readWindowsProcessIdentityTableFresh: async () => {
    if (!table.rows) {
      throw new Error('unreadable')
    }
    return table.rows
  }
}))

import {
  snapshotWindowsProcessTree,
  snapshotWindowsProcessTreeByIdentity,
  terminateWindowsProcessTreeMembers,
  verdictForWindowsProcessTreeRows,
  windowsProcessDescendants
} from './windows-process-tree-identity'
import { expandWindowsProcessTreeMembers } from './windows-process-tree-expansion'

const ROOT = { pid: 10, born: 1_000 }
const row = (pid: number, ppid: number, creationTimeMs?: number): WindowsProcessIdentityRow => ({
  pid,
  ppid,
  name: 'p.exe',
  ...(creationTimeMs === undefined ? {} : { creationTimeMs })
})

afterEach(() => {
  table.rows = []
  vi.restoreAllMocks()
})

describe('windowsProcessDescendants', () => {
  const rows = [
    row(ROOT.pid, 1, ROOT.born),
    row(11, ROOT.pid, 1_001),
    row(12, 11, 1_002),
    // Older than its listed parent: an earlier holder of pid 11 started it.
    row(13, 11, 900),
    row(14, ROOT.pid)
  ]

  it('follows parents by creation time, leaving out a child of unknown age unless strict', () => {
    expect(windowsProcessDescendants(rows, ROOT, false)).toEqual([
      { pid: 11, born: 1_001 },
      { pid: 12, born: 1_002 }
    ])
    expect(windowsProcessDescendants(rows, ROOT, true)).toBeNull()
    expect(windowsProcessDescendants(rows.slice(0, 4), ROOT, true)).toHaveLength(2)
  })

  it('is null once the root pid names another process', () => {
    expect(windowsProcessDescendants([row(ROOT.pid, 1, 5_000)], ROOT, false)).toBeNull()
    expect(windowsProcessDescendants([row(11, ROOT.pid, 1_001)], ROOT, true)).toEqual([
      { pid: 11, born: 1_001 }
    ])
  })

  it('bounds direct root children strictly before rootHandleReleasedAtMs and requires job ownership for members', async () => {
    const releaseMs = 2_000
    const legit = [row(11, ROOT.pid, 1_999), row(12, 11, 2_500)]
    const expected = [
      { pid: 11, born: 1_999 },
      { pid: 12, born: 2_500 }
    ]
    expect(windowsProcessDescendants(legit, ROOT, true, releaseMs)).toEqual(expected)
    table.rows = legit
    // Without job confirmation, bounded late descendants stay observed-only (never signallable).
    expect(await snapshotWindowsProcessTreeByIdentity(ROOT, releaseMs)).toEqual({
      snapshot: { root: ROOT, members: [], observed: expected }
    })
    expect(
      await snapshotWindowsProcessTreeByIdentity(ROOT, releaseMs, (pid) => pid === 11)
    ).toEqual({
      snapshot: { root: ROOT, members: expected }
    })

    for (const stranger of [
      row(20, ROOT.pid, releaseMs),
      row(21, ROOT.pid, releaseMs + 1),
      row(22, ROOT.pid)
    ]) {
      table.rows = [...legit, stranger]
      expect(await snapshotWindowsProcessTreeByIdentity(ROOT, releaseMs)).toEqual({
        snapshot: null,
        reason: 'root-pid-reused'
      })
    }
  })
})

describe('snapshotWindowsProcessTree', () => {
  it('records the tree by creation time, and proves nothing past a child of unknown age', async () => {
    table.rows = [row(ROOT.pid, 1, ROOT.born), row(11, ROOT.pid, 1_001)]
    expect(await snapshotWindowsProcessTree(ROOT.pid)).toEqual({
      root: ROOT,
      members: [{ pid: 11, born: 1_001 }]
    })
    table.rows.push(row(14, ROOT.pid))
    expect(await snapshotWindowsProcessTree(ROOT.pid)).toBeNull()
  })
})

describe('verdictForWindowsProcessTreeRows', () => {
  const snapshot = { root: ROOT, members: [{ pid: 11, born: 1_001 }] }

  it.each([
    ['nothing of the tree is listed', [row(1, 0, 1)], 'exited'],
    ['a member still runs', [row(11, 77, 1_001)], 'live'],
    ['a member pid names a later process', [row(11, 4, 5_000), row(20, 11, 5_001)], 'exited'],
    ['a member started a child after the snapshot', [row(20, 11, 2_000)], 'live'],
    ['the exited root left a child', [row(21, ROOT.pid, 2_000)], 'live'],
    ['a member pid has an unknown age', [row(11, 4)], 'unverifiable']
  ] as const)('%s', (_case, rows, verdict) => {
    expect(verdictForWindowsProcessTreeRows(snapshot, rows)).toBe(verdict)
  })

  it('keeps earlier births when an expanded member reuses a dead member pid', () => {
    const expanded = {
      root: ROOT,
      members: [
        { pid: 11, born: 1_001 },
        { pid: 11, born: 1_020 }
      ]
    }
    expect(verdictForWindowsProcessTreeRows(expanded, [row(20, 11, 1_010)])).toBe('live')
  })

  it('marks equal-timestamp root children unverifiable while excluding strictly later ones', () => {
    const releaseMs = 2_000
    expect(
      verdictForWindowsProcessTreeRows(snapshot, [row(21, ROOT.pid, 1_999)], false, releaseMs)
    ).toBe('live')
    expect(
      verdictForWindowsProcessTreeRows(snapshot, [row(21, ROOT.pid, releaseMs)], false, releaseMs)
    ).toBe('unverifiable')
    expect(
      verdictForWindowsProcessTreeRows(
        snapshot,
        [row(21, ROOT.pid, releaseMs), row(11, 77, 1_001)],
        false,
        releaseMs
      )
    ).toBe('live')
    expect(
      verdictForWindowsProcessTreeRows(snapshot, [row(21, ROOT.pid, 2_001)], false, releaseMs)
    ).toBe('exited')

    const rows = [row(21, ROOT.pid, releaseMs), row(22, ROOT.pid, releaseMs), row(23, 21, 2_005)]
    const expanded = expandWindowsProcessTreeMembers(snapshot, rows, (pid) => pid === 21, releaseMs)
    expect(expanded.incomplete).toBe(false)
    expect(expanded.snapshot.members).toContainEqual({ pid: 21, born: releaseMs })
    expect(expanded.snapshot.members).toContainEqual({ pid: 23, born: 2_005 })
    expect(expanded.snapshot.observed).toBeUndefined()
  })
})

describe('terminateWindowsProcessTreeMembers', () => {
  it('ends only the members their pids still name, and survives a denied kill', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    })
    table.rows = [row(11, 77, 1_001), row(12, 11, 9_999), row(14, 11)]
    const members = [11, 12, 13, 14].map((pid) => ({ pid, born: 1_000 + pid - 10 }))
    terminateWindowsProcessTreeMembers({ root: ROOT, members })
    expect(kill.mock.calls).toEqual([[11]])
  })
})
