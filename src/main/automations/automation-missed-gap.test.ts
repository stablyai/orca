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
import type { Automation } from '#shared/automations/automation-definition'
import { AutomationService } from './automation-service'

let service: AutomationService | undefined

afterEach(async () => {
  service?.stop()
  await closeTestStores()
  vi.useRealTimers()
  rmSync(testState.dir, { recursive: true, force: true })
})

type Store = ReturnType<typeof createStore>

async function historyAfterClosing(
  rrule: string,
  closedAt: string,
  reopenedAt: string,
  beforeClosing?: (store: Store, automation: Automation) => void
) {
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
  beforeClosing?.(store, automation)
  await store.flushPendingOrThrowAsync()
  await closeTestStores()

  vi.setSystemTime(new Date(reopenedAt))
  const reopened = createStore({ storageAuthority: 'runtime' })
  service = new AutomationService(reopened)
  service.start()
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(
    () => expect(reopened.listAutomations()[0].nextRunAt).toBeGreaterThan(Date.now()),
    { timeout: 20_000 }
  )
  service.stop()
  await closeTestStores()

  return createStore({ storageAuthority: 'runtime' })
    .listAutomationRuns(automation.id)
    .toSorted((a, b) => a.scheduledFor - b.scheduledFor)
    .map((run) => ({
      missed: run.status === 'skipped_missed',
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
      missed: true,
      first: '2026-11-23T15:40:00.000Z',
      count: 3,
      last: '2026-11-23T15:44:00.000Z'
    },
    {
      missed: false,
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
    missed: true,
    first: '2026-11-01T00:01:00.000Z',
    count: 1_000,
    last: '2026-11-21T23:59:00.000Z'
  })
})

it('still records older slots when a crash left a newer run saved', async () => {
  const history = await historyAfterClosing(
    '*/2 * * * *',
    '2026-11-23T15:38:00Z',
    '2026-11-23T15:48:00Z',
    (store, automation) =>
      store.parts.automations.createAutomationRun(automation, Date.parse('2026-11-23T15:44:00Z'))
  )
  expect(history.filter((run) => run.missed)).toEqual([
    {
      missed: true,
      first: '2026-11-23T15:40:00.000Z',
      count: 3,
      last: '2026-11-23T15:46:00.000Z'
    }
  ])
})

it('records nothing for an automation edited or removed since it was listed', async () => {
  const due = Date.parse('2026-11-23T15:46:00Z')
  const history = await historyAfterClosing(
    '*/2 * * * *',
    '2026-11-23T15:38:00Z',
    '2026-11-23T15:39:00Z',
    (store, listed) => {
      const { automations } = store.parts
      store.updateAutomation(listed.id, { rrule: '0 9 * * *' })
      expect(automations.recordMissedAutomationGap(listed, due)).toBeNull()
      store.deleteAutomation(listed.id)
      expect(automations.recordMissedAutomationGap(listed, due)).toBeNull()
      store.createAutomation({ ...listed, name: 'kept' })
    }
  )
  expect(history).toEqual([])
})
