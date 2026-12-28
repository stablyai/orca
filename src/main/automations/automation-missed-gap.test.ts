import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { AutomationService } from './automation-service'

let service: AutomationService | undefined

afterEach(async () => {
  service?.stop()
  await closeTestStores()
  vi.useRealTimers()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function historyAfterClosing(rrule: string, closedAt: string, reopenedAt: string) {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-missed-gap-'))
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(new Date(closedAt))
  const store = createStore({ storageAuthority: 'runtime' })
  store.addRepo(makeRepo())
  const automation = store.createAutomation({
    name: 'missed-gap',
    prompt: 'Do nothing',
    agentId: 'codex',
    projectId: 'r1',
    workspaceMode: 'new_per_run',
    timezone: 'UTC',
    rrule,
    dtstart: Date.now(),
    enabled: true,
    missedRunGraceMinutes: 30
  })
  await store.flushPendingOrThrowAsync()
  await closeTestStores()

  vi.setSystemTime(new Date(reopenedAt))
  const reopened = createStore({ storageAuthority: 'runtime' })
  service = new AutomationService(reopened)
  service.start()
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(() => {
    expect(reopened.listAutomations()[0].nextRunAt).toBeGreaterThan(Date.now())
    expect(reopened.listAutomationRuns(automation.id).map((run) => run.status)).toContain(
      'skipped_unavailable'
    )
  })
  service.stop()
  await closeTestStores()

  return createStore({ storageAuthority: 'runtime' })
    .listAutomationRuns(automation.id)
    .toSorted((a, b) => a.scheduledFor - b.scheduledFor)
    .map((run) => ({
      status: run.status,
      first: new Date(run.scheduledFor).toISOString(),
      count: run.occurrenceCount ?? 1,
      last: new Date(run.lastOccurrenceAt ?? run.scheduledFor).toISOString()
    }))
}

it('records the slots Orca was closed through as one missed row', async () => {
  expect(
    await historyAfterClosing('*/2 * * * *', '2026-11-23T15:38:00Z', '2026-11-23T15:46:00Z')
  ).toEqual([
    {
      status: 'skipped_missed',
      first: '2026-11-23T15:40:00.000Z',
      count: 3,
      last: '2026-11-23T15:44:00.000Z'
    },
    {
      status: 'skipped_unavailable',
      first: '2026-11-23T15:46:00.000Z',
      count: 1,
      last: '2026-11-23T15:46:00.000Z'
    }
  ])
})

it('stops counting a long gap at the limit and still shows when it ended', async () => {
  const [gap] = await historyAfterClosing(
    '* * * * *',
    '2026-11-01T00:00:00Z',
    '2026-11-21T23:59:00Z'
  )
  expect(gap).toEqual({
    status: 'skipped_missed',
    first: '2026-11-01T00:01:00.000Z',
    count: 1_000,
    last: '2026-11-21T23:59:00.000Z'
  })
})
