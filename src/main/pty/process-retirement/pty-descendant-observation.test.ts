/**
 * Read-only observational ladder in isolation: verifyDescendantSnapshotReadonly must share the
 * close-path exit-evidence rules (identity = startedAt + pgid, two fresh absences, duplicate-PID
 * and unreadable-table fail-closed) while sending zero signals. The signal module is spied so a
 * regression that wires any kill path into observation fails loudly here.
 */
import { describe, expect, it, vi } from 'vitest'
import type { ProcessTableCapture } from './pty-descendant-fresh-table'
import type * as TerminationModule from './pty-descendant-termination'
import { sendDescendantSignal, type ProcessTableReader } from './pty-descendant-termination'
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

  it('reports exited for a snapshot that already showed an empty tree, without reading', async () => {
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([]), {
        readTable: reads([]),
        verifyMs: 50
      })
    ).toBe('exited')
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

  it('accepts an identity-matched zombie as exit evidence', async () => {
    expect(
      await verifyDescendantSnapshotReadonly(snapshotWith([DESCENDANT]), {
        readTable: reads([{ ...DESCENDANT, zombie: true }]),
        verifyMs: 500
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
