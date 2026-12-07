import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  closeTestStores,
  createStore,
  makeRepo,
  readPersistedState,
  testState
} from '../../persistence/persistence-test-harness'
import { AutomationService } from '../automation-service'
import { createAutomationRunWriter } from './run-writer'

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-automation-admission-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function automationStore() {
  const store = createStore()
  store.addRepo(makeRepo())
  const automation = store.createAutomation({
    name: 'Every half hour',
    prompt: 'Check',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: '*/30 * * * *',
    dtstart: Date.parse('2026-11-01T00:00:00Z'),
    skipIfRunning: true
  })
  return { store, automation }
}

it('settles a failed first save so the next trigger can run after storage recovers', async () => {
  const { store, automation } = automationStore()
  const service = new AutomationService(store, {
    terminalLauncher: {
      available: () => true,
      launch: async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' })
    }
  })
  const failedWrite = new Error('creation flush failed')
  vi.spyOn(store, 'flushPendingOrThrowAsync')
    .mockRejectedValueOnce(failedWrite)
    .mockRejectedValueOnce(new Error('cleanup flush failed'))

  try {
    await expect(service.runNow(automation.id)).rejects.toBe(failedWrite)
    const [failed] = store.listAutomationRuns(automation.id)
    expect(failed.status).toBe('dispatch_failed')

    const next = await service.runNow(automation.id)
    await vi.waitFor(() => {
      expect(readPersistedState().automationRuns).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: failed.id, status: 'dispatch_failed' }),
          expect.objectContaining({ id: next.id, status: 'dispatched' })
        ])
      )
    })
  } finally {
    service.stop()
  }
})

it('does not settle a reused claim even when the caller supplies that claim ID', async () => {
  const { store, automation } = automationStore()
  const occurredAt = Date.now()
  const event = {
    triggerId: 'test-hook',
    source: 'webhook',
    event: 'call',
    key: 'call-1',
    occurredAt,
    text: 'Test webhook'
  } as const
  const options = { id: 'saved-run-id', admit: true } as const
  store.createAutomationRun(automation, occurredAt, 'event', event, options)
  const writer = createAutomationRunWriter(store, null)
  vi.spyOn(store, 'flushPendingOrThrowAsync').mockRejectedValueOnce(new Error('retry flush failed'))

  await expect(writer.createRun(automation, occurredAt, 'event', event, options)).rejects.toThrow(
    'retry flush failed'
  )
  expect(store.listAutomationRuns(automation.id)[0]).toMatchObject({
    id: 'saved-run-id',
    status: 'pending'
  })
})
