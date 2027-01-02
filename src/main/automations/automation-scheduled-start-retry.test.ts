import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { runScheduledOccurrence } from './automation-trigger-runs'
import { resolveAutomationRunTarget } from './ownership/run-target-resolution'
import { updatedAutomationSchedule } from '../persistence/scheduling-automations/automation-schedule-operations'
import { AGENT_HOME, bot, storeWith } from './automation-launch.test-fixture'
import type { AutomationCreateInput } from '#shared/automations/automation-definition'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import { WAIT_EXPIRY_MS } from '#shared/automation-once'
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
    vi.setSystemTime(automation.nextRunAt + 5 * MINUTE)
    const runs = new AutomationService(store)['runs']
    const launch = vi.fn()
    await runScheduledOccurrence(
      {
        store,
        runs,
        wakeGateDelayMs: 0,
        once: null,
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

  describe('changed to run once', () => {
    const on = [{ id: 'ci', source: 'github', event: 'ci_finished', subject: 'o/r#1' }] as const
    const ciFinished = (key: string) => ({
      triggerId: 'ci',
      source: 'github' as const,
      event: 'ci_finished' as const,
      key,
      subject: 'o/r#1',
      occurredAt: Date.now()
    })

    /** The daily automation with a finished run, on a service that removes ended waits. */
    async function ranOnSchedule(outcomeOf: (attempt: number) => Outcome = () => 'starts') {
      const made = await scheduledBotAutomation(outcomeOf)
      const { store, service, automation } = made
      const end = vi.fn(async (id: string) => store.deleteAutomation(id))
      service.once = {
        expire: async ({ id }) => await end(id),
        remove: async (id) => await end(id)
      }
      await made.runFor(2)
      expect(made.launches).toHaveLength(1)
      const saved = () => store.listAutomations().find((entry) => entry.id === automation.id)
      return { ...made, saved }
    }

    it('runs at its new time after earlier runs, then goes', async () => {
      const { store, automation, service, launches, runFor, saved } = await ranOnSchedule()
      const by = Date.now() + 10 * MINUTE
      store.updateAutomation(automation.id, { ...EVENT_ONLY_SCHEDULE, once: { by } })
      await runFor(5)
      expect(saved()).toBeDefined()
      expect(store.listAutomationRuns(automation.id)).toHaveLength(1)
      // Sending it again must not start the wait anew.
      const since = saved()?.once?.since
      store.updateAutomation(automation.id, { once: { by } })
      expect(saved()?.once).toEqual({ by, since })
      await runFor(8)
      service.stop()
      expect(launches.map(({ scheduledFor }) => scheduledFor).slice(1)).toEqual([by])
      expect(saved()).toBeUndefined()
    })

    it('outlives the scheduled run that was still working when it changed', async () => {
      const { store, automation, service, slot, saved } = await ranOnSchedule()
      const next = slot + 24 * 60 * MINUTE
      vi.setSystemTime(next + MINUTE)
      const run = store.parts.automations.createAutomationRun(automation, next)
      store.parts.automations.updateAutomationRun({ runId: run.id, status: 'dispatched' })
      store.updateAutomation(automation.id, {
        ...EVENT_ONLY_SCHEDULE,
        on: [...on],
        once: { by: Date.now() + 60 * MINUTE }
      })
      store.parts.automations.updateAutomationRun({ runId: run.id, status: 'completed' })
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      expect(saved()).toBeDefined()

      // Its own run still ends it.
      const own = store.parts.automations.createAutomationRun(
        saved()!,
        Date.now(),
        'event',
        ciFinished('own')
      )
      store.parts.automations.updateAutomationRun({ runId: own.id, status: 'dispatched' })
      store.updateAutomation(automation.id, { once: { by: Date.now() + 90 * MINUTE } })
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      expect(saved()).toBeDefined()
      store.parts.automations.updateAutomationRun({ runId: own.id, status: 'completed' })
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      service.stop()
      expect(saved()).toBeUndefined()
    })

    it('starts on an event while an event run from before the change still works', async () => {
      const { store, automation, service, launches, saved } = await ranOnSchedule()
      store.updateAutomation(automation.id, { on: [...on] })
      const before = store.parts.automations.createAutomationRun(
        store.listAutomations()[0]!,
        Date.now(),
        'event',
        ciFinished('before')
      )
      store.parts.automations.updateAutomationRun({ runId: before.id, status: 'dispatched' })
      await vi.advanceTimersByTimeAsync(1_000)
      store.updateAutomation(automation.id, { ...EVENT_ONLY_SCHEDULE, once: {} })
      const late = ciFinished('late')
      late.occurredAt -= 500
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await service.runForEvent(automation.id, late)).toBeNull()
      const started = await service.runForEvent(automation.id, ciFinished('after'))
      expect(started?.id).not.toBe(before.id)
      const statusOf = (id?: string) =>
        store.listAutomationRuns(automation.id).find((run) => run.id === id)?.status
      await vi.waitFor(() => expect(statusOf(started?.id)).toBe('completed'))

      // Removing it now would drop the run still working.
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      expect(statusOf(before.id)).toBe('dispatched')
      expect(await service.runForEvent(automation.id, ciFinished('again'))).toBeNull()
      store.parts.automations.updateAutomationRun({ runId: before.id, status: 'completed' })
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      service.stop()
      expect(saved()).toBeUndefined()
      expect(launches.map(({ trigger }) => trigger)).toEqual(['scheduled', 'event'])
    })

    it('counts its 7 days without a deadline from the change', async () => {
      const { store, automation, service, launches, runFor, saved } = await ranOnSchedule()
      service.stop()
      vi.setSystemTime(automation.createdAt + 2 * WAIT_EXPIRY_MS)
      const changedAt = Date.now()
      store.updateAutomation(automation.id, { ...EVENT_ONLY_SCHEDULE, on: [...on], once: {} })
      await runFor(2)
      service.stop()
      expect(saved()).toBeDefined()
      expect(launches).toHaveLength(1)
      vi.setSystemTime(changedAt + WAIT_EXPIRY_MS)
      await runFor(2)
      service.stop()
      expect(launches.map(({ scheduledFor }) => scheduledFor).slice(1)).toEqual([
        changedAt + WAIT_EXPIRY_MS
      ])
    })

    it('retries only its own failed start', async () => {
      const { store, automation, service, launches, runFor, saved } = await ranOnSchedule(
        (attempt) => (attempt < 3 ? 'transient failure' : 'starts')
      )
      const by = Date.now() + 10 * MINUTE
      store.updateAutomation(automation.id, { ...EVENT_ONLY_SCHEDULE, once: { by } })
      await runFor(9)
      expect(launches).toHaveLength(1)
      await runFor(8)
      service.stop()
      expect(launches.map(({ scheduledFor }) => scheduledFor).slice(1)).toEqual([by, by])
      expect(saved()).toBeUndefined()
    })

    it('keeps the wait over a restart, and never launches a run held from before the change', async () => {
      const { store, automation, service } = await ranOnSchedule()
      service.stop()
      const held = store.parts.automations.createAutomationRun(automation, Date.now())
      await vi.advanceTimersByTimeAsync(1_000)
      const by = Date.now() + 10 * MINUTE
      store.updateAutomation(automation.id, { ...EVENT_ONLY_SCHEDULE, once: { by } })
      await store.flushOrThrow()
      await closeTestStores()

      const reopened = createStore()
      vi.spyOn(reopened, 'getBots').mockReturnValue([bot])
      vi.spyOn(reopened, 'getFolderWorkspaces').mockReturnValue([AGENT_HOME])
      const launched: number[] = []
      const restarted = new AutomationService(reopened, {
        botDispatcher: async ({ run }) => {
          launched.push(run.scheduledFor)
          return {
            sessionKind: 'chat',
            chatSessionId: 'home-chat',
            workspaceId: 'f1',
            terminalSessionId: null,
            completion: Promise.resolve({ status: 'completed' })
          }
        }
      })
      const remove = async (id: string) => reopened.deleteAutomation(id)
      restarted.once = { expire: async ({ id }) => await remove(id), remove }
      restarted.start()
      await vi.advanceTimersByTimeAsync(3 * MINUTE)
      expect(launched).toEqual([])
      expect(
        reopened.listAutomationRuns(automation.id).find((run) => run.id === held.id)?.status
      ).toBe('dispatch_failed')
      expect(reopened.listAutomations()[0]?.once?.by).toBe(by)
      await vi.advanceTimersByTimeAsync(8 * MINUTE)
      await vi.waitFor(() => expect(launched).toEqual([by]))
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      restarted.stop()
      expect(reopened.listAutomations()).toEqual([])
    })

    it('keeps a failed one-time automation and its history when start retries exhaust, notifies the owner, and removes it once a manual run succeeds', async () => {
      let shouldFail = true
      const { store, automation } = await storeWith({
        ...EVENT_ONLY_SCHEDULE,
        once: { by: Date.now() + 2 * MINUTE },
        bot: { botId: bot.id, runsIn: 'chat', chat: { sessionId: 'home-chat' }, resultsTo: 'chat' }
      })
      const onRunNotLaunched = vi.fn()
      const launches: { trigger: string; scheduledFor: number }[] = []
      const service = new AutomationService(store, {
        onRunNotLaunched,
        botDispatcher: async ({ run }) => {
          launches.push({ trigger: run.trigger, scheduledFor: run.scheduledFor })
          return {
            sessionKind: 'chat',
            chatSessionId: 'home-chat',
            workspaceId: 'f1',
            terminalSessionId: null,
            completion: Promise.resolve(
              shouldFail
                ? {
                    status: 'dispatch_failed' as const,
                    error: "Claude couldn't start.",
                    notStarted: true as const,
                    retryableStartFailure: true as const
                  }
                : { status: 'completed' as const }
            )
          }
        }
      })
      const remove = vi.fn(async (id: string) => store.deleteAutomation(id))
      service.once = { expire: async ({ id }) => await remove(id), remove }

      service.start()
      for (let elapsed = 0; elapsed < 90; elapsed += 1) {
        await vi.advanceTimersByTimeAsync(MINUTE)
        await vi.waitFor(() =>
          expect(
            store
              .listAutomationRuns(automation.id)
              .every((run) => isFinalAutomationRunStatus(run.status))
          ).toBe(true)
        )
      }

      // Five bounded attempts failed before delivery: definition and history stay, owner is notified once.
      expect(launches).toHaveLength(5)
      expect(remove).not.toHaveBeenCalled()
      expect(store.listAutomations().find((entry) => entry.id === automation.id)).toBeDefined()
      expect(store.listAutomationRuns(automation.id)).toHaveLength(5)
      expect(onRunNotLaunched).toHaveBeenCalledTimes(1)

      // No further automatic retries or removal on later ticks.
      await vi.advanceTimersByTimeAsync(60 * MINUTE)
      expect(launches).toHaveLength(5)
      expect(remove).not.toHaveBeenCalled()
      expect(onRunNotLaunched).toHaveBeenCalledTimes(1)

      // Owner runs it manually once the chat recovers; after it completes, the wait is removed.
      shouldFail = false
      await service.runNow(automation.id)
      await vi.waitFor(() =>
        expect(
          store.listAutomationRuns(automation.id).some((run) => run.status === 'completed')
        ).toBe(true)
      )
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      service.stop()

      expect(remove).toHaveBeenCalledWith(automation.id)
      expect(store.listAutomations()).toEqual([])
    })

    it('keeps a one-time automation when delivery fails non-retryably before starting', async () => {
      const { store, automation } = await storeWith({
        ...EVENT_ONLY_SCHEDULE,
        once: { by: Date.now() + 2 * MINUTE },
        bot: { botId: bot.id, runsIn: 'chat', chat: { sessionId: 'home-chat' }, resultsTo: 'chat' }
      })
      const onRunNotLaunched = vi.fn()
      const service = new AutomationService(store, {
        onRunNotLaunched,
        botDispatcher: async () => ({
          sessionKind: 'chat',
          chatSessionId: 'home-chat',
          workspaceId: 'f1',
          terminalSessionId: null,
          completion: Promise.resolve({
            status: 'dispatch_failed' as const,
            error: 'Provider rejected the prompt.',
            notStarted: true as const
          })
        })
      })
      const remove = vi.fn(async (id: string) => store.deleteAutomation(id))
      service.once = { expire: async ({ id }) => await remove(id), remove }

      service.start()
      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      await vi.waitFor(() => expect(store.listAutomationRuns(automation.id)).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(5 * MINUTE)
      service.stop()

      expect(remove).not.toHaveBeenCalled()
      expect(store.listAutomations().find((entry) => entry.id === automation.id)).toBeDefined()
      expect(onRunNotLaunched).toHaveBeenCalledTimes(1)
    })

    it('still notifies the owner when an earlier commitRun flush rejects and a retry commits it', async () => {
      const { store, automation } = await storeWith({
        ...EVENT_ONLY_SCHEDULE,
        once: { by: Date.now() + 2 * MINUTE },
        bot: { botId: bot.id, runsIn: 'chat', chat: { sessionId: 'home-chat' }, resultsTo: 'chat' }
      })
      const onRunNotLaunched = vi.fn()
      const service = new AutomationService(store, { onRunNotLaunched })
      const run = store.parts.automations.createAutomationRun(automation, automation.once!.by!)
      store.parts.automations.updateAutomationRun({ runId: run.id, status: 'dispatched' })

      const flushSpy = vi
        .spyOn(store, 'flushPendingOrThrowAsync')
        .mockRejectedValueOnce(new Error('disk busy'))

      const result = {
        runId: run.id,
        status: 'dispatch_failed' as const,
        error: 'Provider rejected the prompt.',
        notStarted: true as const
      }
      await expect(service.markDispatchResult(result)).rejects.toThrow('disk busy')
      expect(onRunNotLaunched).not.toHaveBeenCalled()

      flushSpy.mockRestore()
      await service.markDispatchResult(result)
      expect(onRunNotLaunched).toHaveBeenCalledTimes(1)
    })
  })
})
