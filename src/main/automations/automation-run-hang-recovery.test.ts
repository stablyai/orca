import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { AUTOMATION_LAUNCH_BUDGET_MS } from './dispatch/automation-launch-runner'
import type { AutomationLaunch } from './launch/automation-launch'

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.dir
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

async function storeWithAutomation() {
  const store = await createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  const automation = store.createAutomation({
    name: 'Every half hour',
    prompt: 'Check',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: '*/30 * * * *',
    dtstart: new Date('2026-11-01T00:00:00Z').getTime()
  })
  return { store, automation }
}

describe('a run that never launches', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-hang-test-'))
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
    vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('fails at the launch deadline, alerts, and lets the next run launch', async () => {
    const { store, automation } = await storeWithAutomation()
    const launch = vi
      .fn<() => Promise<AutomationLaunch>>()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-2' })
    const onRunNotLaunched = vi.fn()
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true },
      onRunNotLaunched
    })

    const stuck = await service.runNow(automation.id)
    // A manual run is keyed by its start time.
    vi.setSystemTime(Date.now() + 1_000)
    const next = await service.runNow(automation.id)
    const status = (id: string) =>
      store.listAutomationRuns(automation.id).find((run) => run.id === id)?.status
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    expect(status(next.id)).toBe('pending')
    await vi.advanceTimersByTimeAsync(AUTOMATION_LAUNCH_BUDGET_MS + 1_000)

    await vi.waitFor(() => expect(status(next.id)).toBe('dispatched'))
    expect(status(stuck.id)).toBe('dispatch_failed')
    expect(onRunNotLaunched).toHaveBeenCalledTimes(1)
    // The run's id keys its notice, so another stuck run adds a notice instead of replacing it.
    expect(onRunNotLaunched).toHaveBeenCalledWith(
      expect.objectContaining({ id: automation.id }),
      stuck.id
    )
    service.stop()
  })

  it('reruns the newest unclaimed scheduled run once after a restart within Grace', async () => {
    const { store, automation } = await storeWithAutomation()
    // Orca stopped with two occurrences queued behind a stuck launch.
    const older = store.createAutomationRun(
      automation,
      new Date('2026-11-30T09:00:00Z').getTime(),
      'scheduled'
    )
    const newest = store.createAutomationRun(
      automation,
      new Date('2026-11-30T09:30:00Z').getTime(),
      'scheduled'
    )
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' }))
    const onRunNotLaunched = vi.fn()
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true },
      terminalObserver: {
        resolveRunTerminal: () => null,
        observeCompletion: () => new Promise(() => {})
      },
      onRunNotLaunched
    })

    service.start()
    const status = (id: string) =>
      store.listAutomationRuns(automation.id).find((run) => run.id === id)?.status
    await vi.waitFor(() => expect(status(newest.id)).toBe('dispatched'))
    expect(status(older.id)).toBe('dispatch_failed')
    expect(launch).toHaveBeenCalledTimes(1)
    expect(onRunNotLaunched).toHaveBeenCalledTimes(1)
    service.stop()
  })

  it('leaves a run created before the schedule advanced to the due pass, which launches it', async () => {
    vi.setSystemTime(new Date('2026-11-30T09:20:00Z'))
    const { store, automation } = await storeWithAutomation()
    // Orca stopped after saving the 09:30 row and before moving the schedule past it.
    const held = store.createAutomationRun(
      automation,
      new Date('2026-11-30T09:30:00Z').getTime(),
      'scheduled'
    )
    await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
    vi.setSystemTime(new Date('2026-11-30T09:31:00Z'))
    const launch = vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' }))
    const onRunNotLaunched = vi.fn()
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true },
      terminalObserver: {
        resolveRunTerminal: () => null,
        observeCompletion: () => new Promise(() => {})
      },
      onRunNotLaunched
    })

    service.start()
    await vi.waitFor(() =>
      expect(store.listAutomationRuns(automation.id).map((run) => [run.id, run.status])).toEqual([
        [held.id, 'dispatched']
      ])
    )
    expect(launch).toHaveBeenCalledTimes(1)
    expect(onRunNotLaunched).not.toHaveBeenCalled()
    service.stop()
  })
})
