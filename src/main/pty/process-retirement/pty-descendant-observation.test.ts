/**
 * Read-only observational ladder in isolation: verifyDescendantSnapshotReadonly must share the
 * close-path exit-evidence rules (identity = startedAt + pgid, two fresh absences, duplicate-PID
 * and unreadable-table fail-closed) while sending zero signals. The signal module is spied so a
 * regression that wires any kill path into observation fails loudly here.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ProcessTableCapture, ProcessTableReader } from './pty-descendant-fresh-table'
import type * as TerminationModule from './pty-descendant-termination'
import { sendDescendantSignal } from './pty-descendant-termination'
import { verifyDescendantSnapshotReadonly } from './pty-descendant-observation'
import type { DescendantSnapshot } from './pty-descendant-termination'
import type { ProcessTableRow } from './pty-process-table-parser'

vi.mock('./pty-descendant-termination', async (importOriginal) => {
  const actual = await importOriginal<typeof TerminationModule>()
  return { ...actual, sendDescendantSignal: vi.fn() }
})

const DESCENDANT: ProcessTableRow = { pid: 50_000, ppid: 49_999, pgid: 49_999, startedAt: 'd0' }

function snapshotWith(descendants: ProcessTableRow[]): DescendantSnapshot {
  return {
    root: { pid: 49_999, startedAt: 'r0' },
    rootPgid: 49_999,
    descendants,
    capturedAtMs: 1
  }
}

/** Reads report rows in order with strictly fresh capturedAtMs, then repeat the last entry. */
function reads(...steps: ProcessTableRow[][]): ProcessTableReader {
  let call = 0
  const reader = vi.fn(async (): Promise<ProcessTableCapture> => {
    const index = Math.min(call, steps.length - 1)
    call += 1
    return { rows: steps[index], capturedAtMs: 1_000 + call * 100 }
  })
  return Object.assign(reader, { deadlineAllowanceMs: () => 0 })
}

describe('verifyDescendantSnapshotReadonly observes without ever signalling', () => {
  it('proves nothing without a retained snapshot and reads no table', async () => {
    expect(
      await verifyDescendantSnapshotReadonly(undefined, { readTable: reads([]), verifyMs: 50 })
    ).toBe('unverifiable')
    expect(
      await verifyDescendantSnapshotReadonly(null, { readTable: reads([]), verifyMs: 50 })
    ).toBe('unverifiable')
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('reports exited for an empty snapshot only after checking a clean fresh table', async () => {
    const readTable = reads([])
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([]), {
        readTable,
        verifyMs: 50
      })
    ).toBe('exited')
    expect(readTable).toHaveBeenCalledTimes(1)
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('reports live for an empty snapshot when a fresh table shows a post-capture child or group member', async () => {
    const childOfRoot: ProcessTableRow = {
      pid: 50_001,
      ppid: 49_999,
      pgid: 99_999,
      startedAt: 'c1'
    }
    const strayGroupMember: ProcessTableRow = {
      pid: 50_002,
      ppid: 1,
      pgid: 49_999,
      startedAt: 'g1'
    }
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([]), {
        readTable: reads([childOfRoot]),
        verifyMs: 50
      })
    ).toBe('live')
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([]), {
        readTable: reads([strayGroupMember]),
        verifyMs: 50
      })
    ).toBe('live')
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('reports unverifiable for an empty snapshot with unreadable table, duplicate root, or missing root', async () => {
    const unreadable: ProcessTableReader = Object.assign(
      async () => {
        throw new Error('table gone')
      },
      { deadlineAllowanceMs: () => 0 }
    )
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([]), {
        readTable: unreadable,
        verifyMs: 50
      })
    ).toBe('unverifiable')
    const rootA: ProcessTableRow = { pid: 49_999, ppid: 1, pgid: 49_999, startedAt: 'r0' }
    const rootB: ProcessTableRow = { pid: 49_999, ppid: 1, pgid: 49_999, startedAt: 'r1' }
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([]), {
        readTable: reads([rootA, rootB]),
        verifyMs: 50
      })
    ).toBe('unverifiable')
    expect(
      await verifyDescendantSnapshotReadonly(
        { rootPgid: 49_999, descendants: [], capturedAtMs: 1 },
        { readTable: reads([]), verifyMs: 50 }
      )
    ).toBe('unverifiable')
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('reports live immediately for an identity-matched running descendant', async () => {
    const readTable = reads([DESCENDANT])
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable,
        verifyMs: 500
      })
    ).toBe('live')
    expect(readTable).toHaveBeenCalledTimes(1)
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('reports live when a non-empty snapshot descendant has a live forked child', async () => {
    const forked: ProcessTableRow = {
      pid: 50_001,
      ppid: DESCENDANT.pid,
      pgid: 49_999,
      startedAt: 'f1'
    }
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable: reads([{ ...DESCENDANT, zombie: true }, forked]),
        verifyMs: 500,
        verifyContainmentGone: () => true
      })
    ).toBe('live')
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('requires explicit containment proof before declaring a non-empty snapshot exited', async () => {
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable: reads([{ ...DESCENDANT, zombie: true }]),
        verifyMs: 500
      })
    ).toBe('unverifiable')
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable: reads([], []),
        verifyMs: 500
      })
    ).toBe('unverifiable')
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable: reads([{ ...DESCENDANT, zombie: true }]),
        verifyMs: 500,
        verifyContainmentGone: () => false
      })
    ).toBe('unverifiable')
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable: reads([{ ...DESCENDANT, zombie: true }]),
        verifyMs: 500,
        verifyContainmentGone: () => {
          throw new Error('oracle failed')
        }
      })
    ).toBe('unverifiable')
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable: reads([{ ...DESCENDANT, zombie: true }]),
        verifyMs: 500,
        verifyContainmentGone: () => true
      })
    ).toBe('exited')
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('refuses to settle on a single fresh absence followed by unreadable tables', async () => {
    let call = 0
    const flaky: ProcessTableReader = Object.assign(
      async (): Promise<ProcessTableCapture> => {
        call += 1
        if (call === 1) {
          return { rows: [], capturedAtMs: 1_100 }
        }
        throw new Error('table gone')
      },
      { deadlineAllowanceMs: () => 0 }
    )
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable: flaky,
        verifyMs: 120
      })
    ).toBe('unverifiable')
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })

  it('ignores reads older than the last sighting instead of counting phantom absences', async () => {
    let call = 0
    const staleAroundOneFreshRead: ProcessTableReader = Object.assign(
      async (): Promise<ProcessTableCapture> => {
        call += 1
        // Only call 2 starts after the last sighting; the stale reads around it supply no absence
        // evidence. Without the freshness gate the stale read would complete two absences.
        return { rows: [], capturedAtMs: call === 2 ? 1_300 : 0 }
      },
      { deadlineAllowanceMs: () => 0 }
    )
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable: staleAroundOneFreshRead,
        verifyMs: 80
      })
    ).toBe('unverifiable')
    expect(sendDescendantSignal).not.toHaveBeenCalled()
  })
})
