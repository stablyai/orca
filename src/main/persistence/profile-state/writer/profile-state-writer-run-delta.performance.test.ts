// Perf contract: cancelling or updating one automation run serialized every retained run on main and
// again in the writer worker, so one change cost O(history) JSON work twice (#52857). A history that
// per-run rows can't hold (a repeated id) must not cost the writer a second pass either.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { openProfileStateDatabase } from '../database/profile-state-database'
import { ProfileStateSqliteAuthority } from '../profile-state-sqlite-authority'
import { isRecord } from '../documents/profile-state-document-validation'
import { rehydrateAutomationRunSnapshotFromSqlite } from './profile-state-writer-run-rehydrate'
import { parseAutomationRunValues } from '../automation-runs/profile-state-automation-runs-payload'
import { automationRunSegments, serializeAutomationRun } from './profile-state-writer-run-delta'
import {
  automationRunValues,
  parsedAutomationRuns,
  WriterAutomationRunSnapshot
} from './profile-state-writer-run-snapshot'

const roots: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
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

function replaceRunAt(
  runs: readonly unknown[],
  targetIndex: number,
  patch: Record<string, unknown>
): unknown[] {
  return runs.map((entry, index) =>
    index === targetIndex && isRecord(entry) ? { ...entry, ...patch } : entry
  )
}

it(
  'rehydrates from SQLite on cold start and after idle forget() at N=10k and 10N=100k with O(1) main serialization and transfer bytes',
  // N=10k and 10N=100k SQLite seed and rehydration runs need headroom on slower CI runners.
  { timeout: 60_000 },
  () => {
    for (const count of [10_000, 100_000]) {
      const root = mkdtempSync(join(tmpdir(), `orca-run-rehydrate-${count}-`))
      roots.push(root)
      const dbPath = join(root, 'profile-state.db')
      const profileId = `rehydrate-perf-${count}`
      openProfileStateDatabase(dbPath, profileId).db.close()

      const seedAuthority = new ProfileStateSqliteAuthority(dbPath, profileId)
      seedAuthority.readInitialState().takeParsedState?.()
      seedAuthority.writeCompleteSerializedDomains([
        { domain: 'settings', payload: '{"theme":"dark"}' }
      ])
      const initialRuns: Run[] = Array.from({ length: count }, (_, index) => ({
        id: `run-${index}`,
        automationId: `automation-${index % 100}`,
        status: index === count - 1 ? 'dispatched' : 'completed',
        output: `output-${index}-${'x'.repeat(240)}`
      }))
      seedAuthority.writeSerializedAutomationRuns([], initialRuns)
      // An unrelated domain write bumps the profile revision without changing automationRuns.
      seedAuthority.writeSerializedDomains([{ domain: 'settings', payload: '{"theme":"light"}' }])
      seedAuthority.close()

      // Cold start: load persisted state and seed persistedBase from SQLite.
      const loadedAuthority = new ProfileStateSqliteAuthority(dbPath, profileId)
      const initial = loadedAuthority.readInitialState()
      const parsedState = initial.takeParsedState?.()
      const persistedBase = initial.automationRunsBase
      expect(persistedBase).toBeDefined()
      expect(persistedBase?.count).toBe(count)
      expect(persistedBase?.revision).toBeLessThan(loadedAuthority.revision)
      const rawRuns = parsedState?.automationRuns
      if (!Array.isArray(rawRuns)) {
        throw new Error('Expected loaded automationRuns array')
      }
      const loadedRuns: readonly unknown[] = rawRuns
      expect(loadedRuns).toHaveLength(count)

      // 1. Fresh writer (cold start): cancel one run.
      const cancelledRuns = replaceRunAt(loadedRuns, count - 1, { status: 'dispatch_failed' })
      const coldWriter = new WriterAutomationRunSnapshot()
      const coldStringify = vi.spyOn(JSON, 'stringify')
      const coldSegments = automationRunSegments(loadedRuns, cancelledRuns)
      const coldMainStringifies = coldStringify.mock.calls.length
      coldStringify.mockRestore()
      const coldDelta = { persistedBase, segments: coldSegments }
      const coldTransferBytes = Buffer.byteLength(JSON.stringify(coldDelta), 'utf8')
      expect(coldMainStringifies).toBe(1)
      expect(coldTransferBytes).toBeLessThan(2048)

      loadedAuthority.assertCurrentRevision()
      const coldParse = vi.spyOn(JSON, 'parse')
      const coldHistory = coldWriter.resolve({ runDelta: coldDelta }, (base) =>
        rehydrateAutomationRunSnapshotFromSqlite(
          loadedAuthority.openDatabase!,
          loadedAuthority.revision,
          base
        )
      )
      const coldIncoming = parsedAutomationRuns(coldHistory)
      const coldWorkerParses = coldParse.mock.calls.length
      coldParse.mockRestore()
      expect(coldWorkerParses).toBe(1)
      expect(coldIncoming?.presence).toBe('array')
      loadedAuthority.writeSerializedDomains([], { automationRunsAfter: coldIncoming })
      coldWriter.commit(1, coldHistory)

      // 2. Post-idle expiry (forget()) + unrelated domain write: update another run.
      coldWriter.forget()
      const afterCancelBase = {
        revision: loadedAuthority.revision,
        contentHash: coldIncoming!.contentHash,
        count
      }
      loadedAuthority.writeSerializedDomains([
        { domain: 'settings', payload: '{"theme":"system"}' }
      ])

      const updatedRuns = replaceRunAt(cancelledRuns, Math.floor(count / 2), {
        status: 'completed',
        output: 'done'
      })
      const postIdleStringify = vi.spyOn(JSON, 'stringify')
      const postIdleSegments = automationRunSegments(cancelledRuns, updatedRuns)
      const postIdleMainStringifies = postIdleStringify.mock.calls.length
      postIdleStringify.mockRestore()
      const postIdleDelta = {
        base: 1,
        persistedBase: afterCancelBase,
        segments: postIdleSegments
      }
      const postIdleTransferBytes = Buffer.byteLength(JSON.stringify(postIdleDelta), 'utf8')
      expect(postIdleMainStringifies).toBe(1)
      expect(postIdleTransferBytes).toBeLessThan(2048)

      const postIdleParse = vi.spyOn(JSON, 'parse')
      const postIdleHistory = coldWriter.resolve({ runDelta: postIdleDelta }, (base) =>
        rehydrateAutomationRunSnapshotFromSqlite(
          loadedAuthority.openDatabase!,
          loadedAuthority.revision,
          base
        )
      )
      const postIdleIncoming = parsedAutomationRuns(postIdleHistory)
      const postIdleWorkerParses = postIdleParse.mock.calls.length
      postIdleParse.mockRestore()
      expect(postIdleWorkerParses).toBe(1)
      loadedAuthority.writeSerializedDomains([], { automationRunsAfter: postIdleIncoming })

      // Verify exact aggregate hash matches full-history computation at both N and 10N.
      const expected = parseAutomationRunValues(updatedRuns)
      expect(postIdleIncoming?.contentHash).toBe(expected?.contentHash)
      expect(postIdleIncoming?.presence === 'array' ? postIdleIncoming.runs.length : -1).toBe(count)
      loadedAuthority.close()
    }
  }
)
