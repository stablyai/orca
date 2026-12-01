// Perf contract: closes that share one captured process table index it once, however many
// roots they walk, so R closes over P host processes cost P plus their own descendants, not R×P.
import { expect, it } from 'vitest'
import { collectDescendantRows } from './pty-descendant-termination'
import type { ProcessTableRow } from './pty-process-table-parser'

class CountedRows extends Array<ProcessTableRow> {
  passes = 0
  override [Symbol.iterator](): ReturnType<ProcessTableRow[][typeof Symbol.iterator]> {
    this.passes += 1
    return super[Symbol.iterator]()
  }
}

const row = (pid: number, ppid: number): ProcessTableRow => ({
  pid,
  ppid,
  pgid: pid,
  startedAt: `start-${pid}`
})

it('indexes a shared table once for R roots over P processes', () => {
  for (const [roots, processes] of [
    [100, 1_000],
    [1_000, 10_000]
  ]) {
    const table = new CountedRows()
    // Each root owns one child; the rest of the host is unrelated processes.
    for (let index = 0; index < roots; index += 1) {
      table.push(row(10 + index * 2, 1), row(11 + index * 2, 10 + index * 2))
    }
    for (let pid = 10 + roots * 2; table.length < processes; pid += 1) {
      table.push(row(pid, 1))
    }
    const passesBefore = table.passes
    for (let index = 0; index < roots; index += 1) {
      const snapshot = collectDescendantRows(10 + index * 2, table, 0)
      expect(snapshot.descendants.map((child) => child.pid)).toEqual([11 + index * 2])
    }
    // One pass for duplicate roots, one for the index; none per root.
    expect(table.passes - passesBefore).toBe(2)
  }
})
