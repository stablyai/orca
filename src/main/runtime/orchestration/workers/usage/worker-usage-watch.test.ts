import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readThroughReaderEntry } from '../../db/reader-worker/orchestration-reader-test-fixture'
import { watchSettledWorkerUsage } from './worker-usage-watch'

const NOW = Date.parse('2026-06-01T12:00:00Z')
const coordinator = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const workerChat = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')

const known: AutomationRunUsage = {
  status: 'known',
  provider: 'claude',
  model: null,
  inputTokens: 1_000,
  outputTokens: 200,
  cacheReadTokens: 40_000,
  cacheWriteTokens: 5_000,
  reasoningOutputTokens: null,
  totalTokens: 46_200,
  estimatedCostUsd: null,
  estimatedCostSource: null,
  providerSessionId: 'provider-session',
  attribution: 'provider_session_time_window',
  collectedAt: NOW,
  unavailableReason: null,
  unavailableMessage: null
}

let dir: string
let db: OrchestrationDb
let stopReading: () => void
beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  dir = mkdtempSync(path.join(tmpdir(), 'orca-worker-usage-watch-'))
  db = new OrchestrationDb(path.join(dir, 'orchestration.db'))
  stopReading = readThroughReaderEntry()
})
afterEach(() => {
  stopReading()
  db.close()
  rmSync(dir, { recursive: true, force: true })
  vi.useRealTimers()
})

it("records a structured worker's usage after its worker_done, with no report open", async () => {
  const taskId = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Read two files' }).id
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: coordinator },
    maxDepth: 10,
    taskId,
    startOptions: { agent: 'claude' }
  })
  db.db
    .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
    .run(workerChat, dispatch.id)
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  const getAutomationRunUsage = vi.fn(async () => known)
  watchSettledWorkerUsage(db, () => ({ claudeUsage: { getAutomationRunUsage }, codexUsage: null }))

  await vi.advanceTimersByTimeAsync(60_000)
  db.workerReports.settleWorkerReport({
    taskId,
    dispatchId: dispatch.id,
    outcome: 'succeeded',
    result: 'Done'
  })
  const usage = () =>
    db.db.prepare('SELECT status, usage FROM dispatch_contexts WHERE id = ?').get(dispatch.id)
  expect(usage()).toEqual({ status: 'completed', usage: null })

  // Its usage log may still lack the last turn until the settle delay passes.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(usage()?.usage).toBeNull()
  await vi.advanceTimersByTimeAsync(3 * 60_000)
  expect(getAutomationRunUsage).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(usage()?.usage))).toEqual({
    agent: 'claude',
    resumed: false,
    usage: known
  })
})

it('hands an earlier listener everything it is told, the worker session included', () => {
  const heard: unknown[] = []
  db.workerStatusListener = (...change) => heard.push(change)
  watchSettledWorkerUsage(db, () => null)
  db.workerStatusListener?.('ctx-1', 'written', workerChat)
  expect(heard).toEqual([['ctx-1', 'written', workerChat]])
})

it('retries a failed read after its cool-down, though no Dispatch was written since', async () => {
  const taskId = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Read a file' }).id
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: coordinator },
    maxDepth: 10,
    taskId,
    startOptions: { agent: 'claude' }
  })
  db.db
    .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = ? WHERE id = ?')
    .run(workerChat, dispatch.id)
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  db.workerReports.settleWorkerReport({
    taskId,
    dispatchId: dispatch.id,
    outcome: 'succeeded',
    result: 'Done'
  })
  let reads = 0
  const getAutomationRunUsage = vi.fn(async () => {
    reads += 1
    // The usage store is down for the first two reads, each followed by a ten-minute cool-down.
    if (reads <= 2) {
      throw new Error('usage store unavailable')
    }
    return known
  })
  watchSettledWorkerUsage(db, () => ({ claudeUsage: { getAutomationRunUsage }, codexUsage: null }))

  await vi.advanceTimersByTimeAsync(40 * 60_000)
  expect(getAutomationRunUsage).toHaveBeenCalledTimes(3)
  expect(
    JSON.parse(
      String(
        db.db.prepare('SELECT usage FROM dispatch_contexts WHERE id = ?').get(dispatch.id)?.usage
      )
    ).usage
  ).toEqual(known)
})
