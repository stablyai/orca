import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { withAutomationRerunContext } from './automation-rerun'
import { AutomationService } from './automation-service'
import { storeWith } from './automation-launch.test-fixture'
import type { AutomationLauncher } from './launch/automation-launch'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

const MONDAY = Date.parse('2026-11-23T09:00:00Z')
const TUESDAY = Date.parse('2026-11-24T09:00:00Z')
const SATURDAY = Date.parse('2026-11-28T18:00:00Z')

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-rerun-'))
  vi.useFakeTimers({ now: SATURDAY })
})

afterEach(async () => {
  await closeTestStores()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(testState.dir, { recursive: true, force: true })
})

it('keeps a rerun, and a rerun of that rerun, on the selected occurrence', async () => {
  const { store, automation } = await storeWith({ prompt: 'Summarize yesterday.' })
  const failedRun = (at: number) => {
    const run = store.createAutomationRun(automation, at)
    return store.updateAutomationRun({ runId: run.id, status: 'dispatch_failed', error: 'x' })
  }
  const monday = failedRun(MONDAY)
  failedRun(TUESDAY)
  store.updateAutomation(automation.id, { timezone: 'Asia/Tokyo' })
  const launch = vi.fn<AutomationLauncher>(async () => {
    throw new Error('offline')
  })
  const service = new AutomationService(store, {
    terminalLauncher: { launch, available: () => true }
  })
  const row = (id: string) => store.listAutomationRuns(automation.id).find((run) => run.id === id)

  const first = await service.runNow(automation.id, undefined, monday.id)
  expect(first).toMatchObject({
    scheduledFor: MONDAY,
    scheduledTimezone: 'UTC',
    rerun: { sourceRunId: monday.id, originalRunId: monday.id }
  })
  await expect(service.runNow(automation.id, undefined, first.id)).rejects.toThrow('not finished')
  expect((await service.runNow(automation.id, undefined, monday.id)).id).toBe(first.id)
  await vi.waitFor(() => expect(row(first.id)?.status).toBe('dispatch_failed'))
  expect(launch).toHaveBeenCalledTimes(1)
  const sent = launch.mock.calls[0]?.[0].automation.prompt
  expect(sent?.startsWith('Summarize yesterday.')).toBe(true)
  expect(sent).toContain('2026-11-23T09:00:00.000Z')

  const second = await service.runNow(automation.id, undefined, first.id)
  expect(second).toMatchObject({
    scheduledFor: MONDAY,
    scheduledTimezone: 'UTC',
    rerun: { sourceRunId: first.id, originalRunId: monday.id }
  })
  expect(second.id).not.toBe(first.id)

  await vi.waitFor(() => expect(row(second.id)?.status).toBe('dispatch_failed'))
  const now = await service.runNow(automation.id)
  expect(now.scheduledFor).toBeGreaterThanOrEqual(SATURDAY)
  expect(now.scheduledTimezone).toBe('Asia/Tokyo')
  expect(now.rerun).toBeUndefined()
  await vi.waitFor(() => expect(row(now.id)?.status).toBe('dispatch_failed'))
  expect(launch.mock.calls[2]?.[0].automation.prompt).toBe('Summarize yesterday.')
  service.stop()
})

it('never adds the note to a slash command, whose arguments it would become', () => {
  const run = {
    rerun: { sourceRunId: 'r-1', originalRunId: 'r-1' },
    scheduledFor: MONDAY,
    scheduledTimezone: 'UTC'
  }
  expect(withAutomationRerunContext('/goal clear', run)).toBe('/goal clear')
  expect(withAutomationRerunContext(' /goal clear', run)).toBe(' /goal clear')
  expect(withAutomationRerunContext('/tmp/report.md is stale', run)).toContain('this retries run')
})
