import { setImmediate as nextTurn } from 'node:timers/promises'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WindowsProcessIdentityRow } from './windows-process-table'

type Host = {
  rows: WindowsProcessIdentityRow[]
  refused: Set<number>
  /** Stays listed after its end, as a process does while it exits. */
  lingering: Set<number>
  onEnd: (pid: number) => unknown
  onRead: () => unknown
}
const host = vi.hoisted((): Host => ({
  rows: [],
  refused: new Set(),
  lingering: new Set(),
  onEnd: () => {},
  onRead: () => {}
}))

vi.mock('./windows-process-table', () => {
  const born = (pid: number): number | null =>
    host.rows.find((row) => row.pid === pid)?.creationTimeMs ?? null
  return {
    readWindowsProcessCreationTime: born,
    readWindowsProcessIdentityTableFresh: async () => {
      await nextTurn()
      const rows = [...host.rows]
      host.onRead()
      return rows
    },
    windowsProcessTreeAddon: () => ({
      terminateProcessByIdentity: (pid: number, creationTimeMs: number) => {
        if (host.refused.has(pid) || born(pid) !== creationTimeMs) {
          return false
        }
        host.rows = host.rows.filter((row) => row.pid !== pid || host.lingering.has(pid))
        host.onEnd(pid)
        return true
      }
    })
  }
})

import { endWindowsProcessTree } from './windows-process-tree-end'

const NOW = 1_000_000
const row = (pid: number, ppid: number, creationTimeMs: number): WindowsProcessIdentityRow => ({
  pid,
  ppid,
  name: 'p.exe',
  creationTimeMs
})
const taskkill = vi.fn(async () => true)
const running = (): number[] => host.rows.map(({ pid }) => pid)

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  host.refused = new Set()
  host.lingering = new Set()
  host.onEnd = () => {}
  host.onRead = () => {}
  taskkill.mockClear()
})

it('ends the tree and children started while it ends, and nothing whose parent pid was reused', async () => {
  host.rows = [
    row(10, 1, 500_000),
    row(11, 10, 500_100),
    row(12, 11, 500_200),
    row(13, 11, 500_300),
    // An earlier holder of pid 11 started this one.
    row(20, 11, 400_000)
  ]
  host.onEnd = (pid) => {
    if (pid === 13) {
      // 12 exits by itself, and an unrelated process that gets its pid starts a child.
      host.rows = host.rows.filter((entry) => entry.pid !== 12)
      host.rows.push(row(12, 1, NOW - 5), row(21, 12, NOW - 4))
    } else if (pid === 11) {
      host.rows.push(row(14, 11, NOW - 1), row(15, 14, NOW), row(22, 11, NOW + 60_000))
    }
  }

  await expect(endWindowsProcessTree(10, taskkill)).resolves.toBe(true)
  expect(running()).toEqual([20, 12, 21, 22])
})

it('does not follow a pid that was reused and freed again', async () => {
  host.rows = [row(10, 1, 500_000), row(12, 10, 500_200), row(13, 10, 500_300)]
  host.onEnd = (pid) => {
    if (pid === 13) {
      host.rows = host.rows.filter((entry) => entry.pid !== 12)
      host.rows.push(row(21, 12, NOW - 4), row(22, 13, NOW))
    }
  }

  await expect(endWindowsProcessTree(10, taskkill)).resolves.toBe(false)
  expect(running()).toEqual([21, 22])
})

it('ends only what an exited root surely started, and does not call the tree ended', async () => {
  host.rows = [row(10, 1, 500_000)]
  const stop = endWindowsProcessTree(10, taskkill)
  // Pid 10 went to another process, which started 21 and exited too.
  host.rows = [row(11, 10, 500_100), row(12, 11, NOW + 5), row(21, 10, NOW + 5)]

  await expect(stop).resolves.toBe(false)
  expect(running()).toEqual([21])
  expect(taskkill).not.toHaveBeenCalled()
})

describe.each([
  { state: 'gone', lingering: [] },
  { state: 'still listed', lingering: [11, 13, 14] }
])('with ended parents $state', ({ lingering }: { lingering: number[] }) => {
  beforeEach(() => {
    host.lingering = new Set(lingering)
  })

  it('does not trust taskkill for a refused child whose parent was ended', async () => {
    host.refused = new Set([10, 12])
    host.rows = [row(10, 1, 500_000), row(11, 10, 500_100)]
    host.onEnd = () => host.rows.push(row(12, 11, NOW - 1))

    await expect(endWindowsProcessTree(10, taskkill)).resolves.toBe(false)
    expect(taskkill).toHaveBeenCalledTimes(1)
  })

  it('ends every late child before it leaves a refused process to taskkill', async () => {
    host.refused = new Set([12])
    host.rows = [row(10, 1, 500_000), row(12, 10, 500_200), row(13, 10, 500_300)]
    host.onEnd = (pid) => {
      if (pid < 15) {
        host.rows.push(row(pid + 1, pid, NOW - 1))
      }
    }

    await expect(endWindowsProcessTree(10, taskkill)).resolves.toBe(true)
    expect(running().filter((pid) => !lingering.includes(pid))).toEqual([10, 12])
    expect(taskkill).toHaveBeenCalledTimes(1)
  })
})

it('still confirms the end after a busy first read, when a member exited by itself', async () => {
  host.rows = [row(10, 1, 500_000), row(11, 10, 500_100), row(12, 10, 500_200)]
  host.onRead = () => {
    host.onRead = () => {}
    host.rows = host.rows.filter(({ pid }) => pid !== 12)
    const busyUntil = performance.now() + 300
    while (performance.now() < busyUntil) {}
  }
  host.onEnd = (pid) => {
    if (pid === 11) {
      host.rows.push(row(13, 11, NOW - 1))
    }
  }

  await expect(endWindowsProcessTree(10, taskkill)).resolves.toBe(true)
  expect(running()).toEqual([])
  expect(taskkill).not.toHaveBeenCalled()
})

it('leaves a refused process reachable from the root for taskkill', async () => {
  host.refused = new Set([12])
  host.rows = [
    row(10, 1, 500_000),
    row(11, 10, 500_100),
    row(12, 11, 500_200),
    row(13, 10, 500_300)
  ]
  taskkill.mockImplementationOnce(async () => {
    expect(running()).toEqual([10, 11, 12])
    return true
  })

  await expect(endWindowsProcessTree(10, taskkill)).resolves.toBe(true)
  expect(taskkill).toHaveBeenCalledTimes(1)
})
