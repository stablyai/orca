// Perf contract: cancelling or updating one automation run serialized every retained run on main and
// again in the writer worker, so one change cost O(history) JSON work twice (#52857). A history that
// per-run rows can't hold (a repeated id) must not cost the writer a second pass either.

import { afterEach, expect, it, vi } from 'vitest'
import { parseAutomationRunValues } from '../automation-runs/profile-state-automation-runs-payload'
import { automationRunSegments, serializeAutomationRun } from './profile-state-writer-run-delta'
import {
  automationRunValues,
  parsedAutomationRuns,
  WriterAutomationRunSnapshot
} from './profile-state-writer-run-snapshot'

afterEach(() => {
  vi.restoreAllMocks()
})

type Run = { id: string; automationId: string; status: string; output: string }

function retained(count: number): Run[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `run-${index}`,
    automationId: `automation-${index % 10}`,
    status: 'completed',
    output: `output ${index} `.repeat(20)
  }))
}

/** JSON work on main and in the writer for one write after the writer holds `before`. */
function jsonWork(before: Run[], after: Run[]) {
  const snapshot = new WriterAutomationRunSnapshot()
  snapshot.commit(1, snapshot.resolve({ runPayloads: before.map(serializeAutomationRun) }))
  const stringify = vi.spyOn(JSON, 'stringify')
  const parse = vi.spyOn(JSON, 'parse')
  const history = snapshot.resolve({
    runDelta: { base: 1, segments: automationRunSegments(before, after) }
  })
  const incoming = parsedAutomationRuns(history)
  const work = { stringify: stringify.mock.calls.length, parse: parse.mock.calls.length }
  vi.restoreAllMocks()
  expect(incoming).toEqual(parseAutomationRunValues(after))
  return work
}

it('serializes only the changed run when one run of a large history is cancelled or created', () => {
  const work = [100, 1_000].map((count) => {
    const runs = retained(count)
    const middle = runs[count / 2]
    const cancelled = runs.map((run) =>
      run === middle ? { ...run, status: 'dispatch_failed' } : run
    )
    const created = [
      ...runs.slice(1),
      { id: 'run-new', automationId: 'automation-0', status: 'pending', output: '' }
    ]
    return { cancel: jsonWork(runs, cancelled), create: jsonWork(runs, created) }
  })

  // One stringify on main and one parse in the writer, at either history size.
  expect(work[0]).toEqual({
    cancel: { stringify: 1, parse: 1 },
    create: { stringify: 1, parse: 1 }
  })
  expect(work[1]).toEqual(work[0])
})

it('parses a cold history with a repeated run id once, and serializes or hashes none of it in the writer', () => {
  for (const count of [100, 1_000]) {
    const runs = retained(count)
    const repeated = [...runs, runs[0]]
    const payloads = repeated.map(serializeAutomationRun)
    const stringify = vi.spyOn(JSON, 'stringify')
    const parse = vi.spyOn(JSON, 'parse')
    const history = new WriterAutomationRunSnapshot().resolve({ runPayloads: payloads })
    const incoming = parsedAutomationRuns(history)
    const values = automationRunValues(history)
    const work = {
      stringify: stringify.mock.calls.length,
      parse: parse.mock.calls.length,
      hashed: history.entries.filter((entry) => entry?.contentHash !== undefined).length
    }
    vi.restoreAllMocks()
    expect(incoming).toBeUndefined()
    expect(values).toEqual(repeated)
    expect(work).toEqual({ stringify: 0, parse: count + 1, hashed: 0 })
  }
})
