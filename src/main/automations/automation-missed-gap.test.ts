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
import { indexLatestAutomationRuns } from '#shared/automation-last-run'
import { summarizeAutomationRunUsage } from '#shared/automations/history/automation-usage-summary'
import { AutomationService } from './automation-service'
import { pickRestartCatchUpRuns } from './dispatch/automation-restart-catch-up'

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

  const saved = createStore({ storageAuthority: 'runtime' }).listAutomationRuns(automation.id)
  // Newest first; the clock is frozen, so both rows of a catch-up are made in one millisecond.
  expect(saved.findIndex((run) => run.status === 'skipped_missed')).not.toBe(0)
  return saved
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
    '2026-11-21T23:59:00Z',
    (store, automation) => {
      const { automations } = store.parts
      const error = 'Host unavailable'
      const run = automations.createAutomationRun(automation, Date.parse('2026-11-21T23:59:00Z'))
      automations.updateAutomationRun({ runId: run.id, status: 'skipped_unavailable', error })
    }
  )
  expect(gap).toEqual({
    missed: true,
    first: '2026-11-01T00:01:00.000Z',
    count: 1_000,
    last: '2026-11-21T23:58:00.000Z'
  })
})

it('still records older slots when a crash left a newer run saved', async () => {
  const history = await historyAfterClosing(
    '*/2 * * * *',
    '2026-11-23T15:38:00Z',
    '2026-11-23T15:48:00Z',
    (store, automation) => {
      const { automations } = store.parts
      const error = 'Host unavailable'
      const run = automations.createAutomationRun(automation, Date.parse('2026-11-23T15:38:00Z'))
      automations.updateAutomationRun({ runId: run.id, status: 'skipped_unavailable', error })
      automations.recordRepeatedAutomationSkip(
        automation.id,
        error,
        Date.parse('2026-11-23T15:44:00Z')
      )
    }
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

it('records nothing for an automation paused, rescheduled or removed since it was listed', async () => {
  const due = Date.parse('2026-11-23T15:46:00Z')
  const history = await historyAfterClosing(
    '*/2 * * * *',
    '2026-11-23T15:38:00Z',
    '2026-11-23T15:39:00Z',
    (store, listed) => {
      const { automations } = store.parts
      store.updateAutomation(listed.id, { enabled: false })
      expect(automations.recordMissedAutomationGap(listed, due)).toBeNull()
      store.updateAutomation(listed.id, { rrule: '0 9 * * *', enabled: true })
      expect(automations.recordMissedAutomationGap(listed, due)).toBeNull()
      store.deleteAutomation(listed.id)
      expect(automations.recordMissedAutomationGap(listed, due)).toBeNull()
      store.createAutomation({ ...listed, name: 'kept' })
    }
  )
  expect(history).toEqual([])
})

it('keeps a queued run and a refusal streak across a missed row', async () => {
  const at = (time: string) => Date.parse(`2026-11-23T${time}:00Z`)
  await historyAfterClosing(
    '*/2 * * * *',
    '2026-11-23T15:38:00Z',
    '2026-11-23T15:39:00Z',
    (store, automation) => {
      const { automations } = store.parts
      const queued = automations.createAutomationRun(automation, at('15:38'))
      vi.setSystemTime(at('15:44'))
      const missed = automations.recordMissedAutomationGap(automation, at('15:44'))
      expect(missed?.occurrenceCount).toBe(2)
      const picked = pickRestartCatchUpRuns([automation], automations.listAutomationRuns())
      expect(picked.get(automation.id)?.id).toBe(queued.id)

      const error = 'Host unavailable'
      automations.updateAutomationRun({ runId: queued.id, status: 'skipped_unavailable', error })
      const folded = automations.recordRepeatedAutomationSkip(automation.id, error, at('15:44'))
      expect(folded?.id).toBe(queued.id)
      const runs = [...store.listAutomationRuns(automation.id)]
      expect(indexLatestAutomationRuns(runs).get(automation.id)?.id).toBe(queued.id)
      expect(summarizeAutomationRunUsage(runs).lastRunStatus).toBe('skipped_unavailable')
      store.deleteAutomation(automation.id)
      store.createAutomation({ ...automation, name: 'kept' })
    }
  )
})
