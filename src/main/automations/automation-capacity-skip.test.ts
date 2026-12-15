import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Automation } from '../../shared/automations/automation-definition'
import type { HarnessRun } from '../../shared/harness/harness-run-types'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import type { Store } from '../persistence/loading-store/store'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { TICK_MS, tickAt } from './automation-service-tick.test-fixture'
import { AutomationService } from './automation-service'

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

const RUN_WORKSPACE = 'r1::/repo/auto-run-1'

function liveFlow(worktreeId: string): HarnessRun {
  return {
    id: 'flow-1',
    mode: 'chat',
    chatSessionId: null,
    chatTasks: [],
    flowId: 'ticket',
    flowName: 'Ticket',
    flow: {
      schemaVersion: 1,
      id: 'ticket',
      name: 'Ticket',
      description: '',
      scope: { kind: 'global' },
      basedOnFlowId: null,
      defaultAgent: 'claude',
      sharedInstructions: '',
      project: {
        appCommand: '',
        appUrl: '',
        testCommand: '',
        evidenceTool: '',
        notes: '',
        prMode: 'single'
      },
      nodes: [],
      edges: [],
      updatedAt: 1
    },
    worktreeId,
    status: 'running',
    vars: {},
    steps: [],
    pending: [],
    error: null,
    createdAt: 1,
    updatedAt: 1
  }
}

/** An automation whose earlier run created a workspace that now drives one Harness flow. */
async function seedBusyAutomation(maxParallelRuns: number | null): Promise<{
  store: Store
  automation: Automation
}> {
  const store = await createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  const created = store.createAutomation({
    name: 'Tickets',
    prompt: 'Take the next ticket',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'new_per_run',
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: new Date('2026-05-12T00:00:00').getTime()
  })
  const automation = store.updateAutomation(created.id, { maxParallelRuns })
  // Why: main spreads scheduled occurrences, so a test that ticks at an exact time needs no jitter.
  vi.spyOn(store, 'getAutomationScheduleSpreadMs').mockReturnValue(0)
  const earlier = store.createAutomationRun(automation, Date.now() - 60_000, 'manual')
  store.updateAutomationRun({ runId: earlier.id, status: 'completed', workspaceId: RUN_WORKSPACE })
  return { store, automation }
}

function serviceFor(
  store: Store,
  launch: () => Promise<{ workspaceId: string; terminalSessionId: string }>
) {
  const service = new AutomationService(store, {
    tickMs: TICK_MS,
    terminalLauncher: { launch, available: () => true },
    harnessRuns: async () => [liveFlow(RUN_WORKSPACE)]
  })
  service.start()
  return service
}

describe('automation parallel-run limit', () => {
  beforeEach(async () => {
    testState.dir = mkdtempSync(join(tmpdir(), 'topo-capacity-skip-test-'))
    // Why: dispatch imports this lazily, and a cold import never resolves once timers are faked.
    await import('./dispatch/automation-dispatch-request')
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-13T08:00:00'))
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    removeTreeSync(testState.dir)
  })

  it('skips a scheduled check with the capacity reason while the limit is reached', async () => {
    const { store, automation } = await seedBusyAutomation(1)
    const launch = vi.fn(async () => ({ workspaceId: 'wt-2', terminalSessionId: 'tab-2' }))
    const service = serviceFor(store, launch)
    await tickAt('2026-05-13T09:00:30')
    await tickAt('2026-05-14T09:00:30')
    await vi.waitFor(() =>
      expect(store.listAutomationRuns(automation.id)[0]?.occurrenceCount).toBe(2)
    )

    expect(launch).not.toHaveBeenCalled()
    expect(store.listAutomationRuns(automation.id)).toHaveLength(2)
    service.stop()
  })

  it('dispatches while active work is below the limit', async () => {
    const { store, automation } = await seedBusyAutomation(2)
    const launch = vi.fn(async () => ({ workspaceId: 'wt-2', terminalSessionId: 'tab-2' }))
    const service = serviceFor(store, launch)

    await tickAt('2026-05-13T09:00:30')
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))

    expect(store.listAutomationRuns(automation.id)[0]?.errorCode).toBeUndefined()
    service.stop()
  })

  it('keeps overlapping runs when no limit is set', async () => {
    const { store, automation } = await seedBusyAutomation(null)
    const launch = vi.fn(async () => ({ workspaceId: 'wt-2', terminalSessionId: 'tab-2' }))
    const service = serviceFor(store, launch)

    expect(store.listAutomations()[0]?.maxParallelRuns).toBeUndefined()
    await tickAt('2026-05-13T09:00:30')
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    expect(automation.maxParallelRuns).toBeUndefined()
    service.stop()
  })
})
