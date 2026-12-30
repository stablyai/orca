import { closeTestStores, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { runScheduledOccurrence } from './automation-trigger-runs'
import { resolveAutomationRunTarget } from './ownership/run-target-resolution'
import { updatedAutomationSchedule } from '../persistence/scheduling-automations/automation-schedule-operations'
import { bot, storeWith } from './automation-launch.test-fixture'
import type { AutomationCreateInput } from '#shared/automations/automation-definition'
import { isFinalAutomationRunStatus } from '#shared/automations/history/automation-run'
import { wslMoveCutoverFixture } from '../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { removeUncommittedWslMoveCutover } from '../persistence/moving-wsl-projects/cutover-recovery/wsl-move-cutover-journal'
import { loadWslMoveFence } from '../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const MINUTE = 60_000
const DAILY = '0 9 * * *'

type Outcome = 'starts' | 'transient failure' | 'permanent failure'

/** A bot automation whose launches end as `outcomeOf` says, by attempt number. */
async function scheduledBotAutomation(
  outcomeOf: (attempt: number) => Outcome,
  input: Partial<AutomationCreateInput> = {}
) {
  const { store, automation } = await storeWith({
    rrule: DAILY,
    timezoneExplicit: true,
    bot: { botId: bot.id, runsIn: 'chat', chat: { sessionId: 'home-chat' }, resultsTo: 'chat' },
    ...input
  })
  const slot = automation.nextRunAt
  const firstStart = slot + store.parts.automations.getAutomationScheduleSpreadMs(automation, slot)
  vi.setSystemTime(firstStart - MINUTE)
  const launches: { trigger: string; scheduledFor: number; at: number }[] = []
  const service = new AutomationService(store, {
    botDispatcher: async ({ run }) => {
      const outcome = outcomeOf(launches.length + 1)
      launches.push({
        trigger: run.trigger,
        scheduledFor: run.scheduledFor,
        at: Date.now()
      })
      return {
        sessionKind: 'chat',
        chatSessionId: 'home-chat',
        workspaceId: 'f1',
        terminalSessionId: null,
        completion: Promise.resolve(
          outcome === 'starts'
            ? { status: 'completed' as const }
            : {
                status: 'dispatch_failed' as const,
                error: "Claude couldn't start.",
                notStarted: true as const,
                ...(outcome === 'transient failure' ? { retryableStartFailure: true as const } : {})
              }
        )
      }
    }
  })
  // The default second is too short for a real dispatch on a busy runner.
  const settled = () =>
    vi.waitFor(
      () =>
        expect(
          store
            .listAutomationRuns(automation.id)
            .every((run) => isFinalAutomationRunStatus(run.status))
        ).toBe(true),
      { timeout: 10_000 }
    )
  const runFor = async (minutes: number) => {
    service.start()
    for (let elapsed = 0; elapsed < minutes; elapsed += 1) {
      await vi.advanceTimersByTimeAsync(MINUTE)
      await settled()
    }
  }
  return { store, automation, service, slot, launches, runFor, settled }
}

describe('a recurring run whose agent fails to start', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-scheduled-start-retry-'))
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
    vi.setSystemTime(new Date('2026-12-09T00:00:00Z'))
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('tries the same slot again with backoff until it starts, then no more', async () => {
    const { store, automation, service, slot, launches, runFor } = await scheduledBotAutomation(
      (attempt) => (attempt < 3 ? 'transient failure' : 'starts')
    )
    await runFor(60)
    service.stop()
    expect(launches.map((launch) => launch.scheduledFor)).toEqual([slot, slot, slot])
    const [first, second, third] = launches.map((launch) => launch.at)
    expect(second! - first!).toBeGreaterThanOrEqual(2 * MINUTE)
    expect(third! - second!).toBeGreaterThanOrEqual(5 * MINUTE)
    expect(store.listAutomationRuns(automation.id).map((run) => run.status)).toEqual([
      'completed',
      'dispatch_failed',
      'dispatch_failed'
    ])
  })

  it('gives up after five tries', async () => {
    const { service, launches, runFor } = await scheduledBotAutomation(() => 'transient failure')
    await runFor(120)
    service.stop()
    expect(launches).toHaveLength(5)
  })

  it('leaves the old slot once the next one comes', async () => {
    const { service, slot, launches, runFor } = await scheduledBotAutomation(
      (attempt) => (attempt < 4 ? 'transient failure' : 'starts'),
      { rrule: '*/15 * * * *' }
    )
    await runFor(25)
    service.stop()
    const nextSlot = slot + 15 * MINUTE
    expect(launches.map((launch) => launch.scheduledFor)).toEqual([slot, slot, slot, nextSlot])
  })

  it('retries later, and keeps the next slot, when a retry cannot be evaluated', async () => {
    const { store, service, slot, launches, runFor } = await scheduledBotAutomation(
      (attempt) => (attempt === 1 ? 'transient failure' : 'starts'),
      { rrule: '*/15 * * * *' }
    )
    await runFor(1)
    vi.spyOn(store.parts.automations, 'getLatestAutomationOccurrence').mockImplementationOnce(
      () => {
        throw new Error('unreadable schedule')
      }
    )
    await runFor(20)
    service.stop()
    expect(launches.map((launch) => launch.scheduledFor)).toEqual([slot, slot, slot + 15 * MINUTE])
  })

  it('stops retrying outside the missed-run grace', async () => {
    const { service, launches, runFor } = await scheduledBotAutomation(() => 'transient failure', {
      missedRunGraceMinutes: 10
    })
    await runFor(60)
    service.stop()
    expect(launches).toHaveLength(3)
  })

  it('does not run the job twice after Run now already ran it', async () => {
    const { service, automation, launches, runFor, settled } = await scheduledBotAutomation(
      (attempt) => (attempt === 1 ? 'transient failure' : 'starts')
    )
    await runFor(2)
    await service.runNow(automation.id)
    await settled()
    await runFor(60)
    service.stop()
    expect(launches.map((launch) => launch.trigger)).toEqual(['scheduled', 'manual'])
  })

  it('waits while the bot is refused, without adding a run each tick', async () => {
    const { store, automation, service, launches, runFor } = await scheduledBotAutomation(
      (attempt) => (attempt === 1 ? 'transient failure' : 'starts')
    )
    await runFor(1)
    vi.mocked(store.getBots).mockReturnValue([{ ...bot, paused: true }])
    await runFor(10)
    expect(store.listAutomationRuns(automation.id)).toHaveLength(1)
    vi.mocked(store.getBots).mockReturnValue([bot])
    await runFor(2)
    service.stop()
    expect(launches).toHaveLength(2)
  })

  it('tries again after the bot was paused between a retry being due and its launch', async () => {
    const { store, automation, service, slot, launches, runFor } = await scheduledBotAutomation(
      (attempt) => (attempt === 1 ? 'transient failure' : 'starts')
    )
    await runFor(1)
    const createRun = store.parts.automations.createAutomationRun.bind(store.parts.automations)
    vi.spyOn(store.parts.automations, 'createAutomationRun').mockImplementationOnce((...args) => {
      vi.mocked(store.getBots).mockReturnValue([{ ...bot, paused: true }])
      return createRun(...args)
    })
    await runFor(4)
    vi.mocked(store.getBots).mockReturnValue([bot])
    await runFor(60)
    service.stop()
    expect(launches.map((launch) => launch.scheduledFor)).toEqual([slot, slot])
    expect(store.listAutomationRuns(automation.id).map((run) => run.status)).toEqual([
      'completed',
      'skipped_unavailable',
      'dispatch_failed'
    ])
  })

  it.each([
    ['the failure is permanent', 'permanent failure' as const, true],
    ['the automation was paused', 'transient failure' as const, false]
  ])('does not retry when %s', async (_name, outcome, enabled) => {
    const { store, automation, service, launches, runFor } = await scheduledBotAutomation(
      () => outcome
    )
    await runFor(1)
    store.updateAutomation(automation.id, { enabled })
    await runFor(30)
    service.stop()
    expect(launches).toHaveLength(1)
  })

  it('waits while its project moves to a WSL host, then runs the slot once', async () => {
    const { store, automation } = await storeWith({ rrule: '*/15 * * * *', timezoneExplicit: true })
    const slot = automation.nextRunAt
    const launch = vi.fn(async () => {
      throw new Error('no terminal in this test')
    })
    const service = new AutomationService(store, {
      terminalLauncher: { available: () => true, launch }
    })
    seedWslMoveCutover(
      testState.dir,
      wslMoveCutoverFixture('move-1', 'quiesced', {}, { repoIds: ['r1'] })
    )
    loadWslMoveFence(testState.dir)
    // The move compares these with what it exported, and stops when they differ.
    const exported = () =>
      JSON.stringify([store.listAutomations(), store.listAutomationRuns(automation.id)])
    const before = exported()

    service.start()
    await vi.advanceTimersByTimeAsync(slot + 5 * MINUTE - Date.now())
    expect(exported()).toBe(before)

    removeUncommittedWslMoveCutover(testState.dir, 'move-1')
    await vi.advanceTimersByTimeAsync(3 * MINUTE)
    service.stop()
    expect(store.listAutomationRuns(automation.id).map((run) => run.scheduledFor)).toEqual([slot])
  })

  it('keeps the slot that came due while a moved automation was off, when asked to', async () => {
    const { store, automation } = await storeWith({ rrule: '*/15 * * * *', timezoneExplicit: true })
    const slot = automation.nextRunAt
    store.updateAutomation(automation.id, { enabled: false })
    vi.setSystemTime(slot + 5 * MINUTE)
    const updated = store.updateAutomation(automation.id, { enabled: true, keepDueRun: true })
    expect(updated.nextRunAt).toBe(slot)
    expect(updated).not.toHaveProperty('keepDueRun')
  })

  it('reads a slot that is not due anew in the zone of the host', async () => {
    const { automation } = await storeWith({ rrule: DAILY, timezone: 'America/New_York' })
    const elsewhere = { ...automation, enabled: false, nextRunAt: Date.parse('2026-11-02T08:00Z') }
    const { nextRunAt } = updatedAutomationSchedule(
      elsewhere,
      { enabled: true, keepDueRun: true },
      'runtime',
      Date.parse('2026-11-02T07:00Z')
    )
    expect(new Date(nextRunAt).toISOString()).toBe('2026-11-02T14:00:00.000Z')
  })

  it('writes nothing when the move locks the project during the check before a run', async () => {
    const { store, automation } = await storeWith({ rrule: '*/15 * * * *', timezoneExplicit: true })
    vi.setSystemTime(automation.nextRunAt + MINUTE)
    const runs = new AutomationService(store)['runs']
    const launch = vi.fn()
    await runScheduledOccurrence(
      {
        store,
        runs,
        wakeGateDelayMs: 0,
        once: undefined,
        inLane: (_id, operation) => operation(),
        resolveTarget: (row) => resolveAutomationRunTarget(store, row),
        describeRefusal: async () => {
          seedWslMoveCutover(
            testState.dir,
            wslMoveCutoverFixture('move-1', 'quiesced', {}, { repoIds: ['r1'] })
          )
          loadWslMoveFence(testState.dir)
          return null
        },
        dispatch: vi.fn(),
        launch
      },
      automation,
      Date.now()
    )
    removeUncommittedWslMoveCutover(testState.dir, 'move-1')
    expect(launch).not.toHaveBeenCalled()
    expect(store.listAutomationRuns(automation.id)).toEqual([])
    expect(store.listAutomations()[0].nextRunAt).toBe(automation.nextRunAt)
  })
})
