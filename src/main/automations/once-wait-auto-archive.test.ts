import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { AutomationService } from './automation-service'
import { EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { Automation } from '#shared/automations/automation-definition'
import type { BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import { pendingWaits, WAIT_EXPIRY_MS } from '#shared/automation-once'
import { waitEndEffects } from '../bots/automations/bot-waits'
import { isTheirs } from '../bots/team-share/teammate-automations'
import { runDueAutomations } from './automation-due-runs'
import type { AutomationTriggerRunContext } from './automation-trigger-runs'
import { archiveEndedOnceWaits } from './once-wait-archive-host'
import { AUTOMATION_METHODS } from '../runtime/rpc/methods/automations/automations'
import {
  runArchiveEndedWaits,
  type ArchiveEndedWaitsRpcDeps
} from '../runtime/rpc/methods/automations/automation-archive-ended-waits'
import { LOOK_AROUND_REFUSAL } from '../bots/bot-look-around-policy'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const TICK_MS = 60_000
const HOUR = 3_600_000

describe('main-process one-time bot wait auto-archiving and bulk cleanup', () => {
  let store: Awaited<ReturnType<typeof createStore>>

  beforeEach(async () => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-once-wait-archive-test-'))
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'))
    store = await createStore()
    store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  function createOnceWait(overrides: {
    name: string
    by?: number
    enabled?: boolean
    botId?: string
  }) {
    return store.createAutomation({
      name: overrides.name,
      prompt: 'Check worker progress',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'folder:fw-1',
      timezone: 'UTC',
      ...EVENT_ONLY_SCHEDULE,
      enabled: overrides.enabled ?? true,
      bot: { botId: overrides.botId ?? 'bot-1', runsIn: 'chat', resultsTo: 'chat' },
      once: overrides.by === undefined ? {} : { by: overrides.by }
    })
  }

  it('auto-archives finished, expired, and cancelled one-time waits while preserving pending, running, and recurring entries', async () => {
    const now = Date.now()
    const finished = createOnceWait({ name: 'Finished wait', by: now + HOUR })
    const finishedRun = store.parts.automations.createAutomationRun(finished, now - 10_000)
    store.parts.automations.updateAutomationRun({
      runId: finishedRun.id,
      status: 'completed',
      sessionKind: 'chat',
      chatSessionId: 'chat-1'
    })

    const cancelled = createOnceWait({ name: 'Disabled wait', by: now + 3 * HOUR, enabled: false })

    const expiredSkipped = createOnceWait({ name: 'Expired missed wait', by: now + 1_000 })
    const expiredRun = store.parts.automations.createAutomationRun(expiredSkipped, now + 1_000)
    store.parts.automations.updateAutomationRun({
      runId: expiredRun.id,
      status: 'skipped_missed',
      error: 'Missed grace window'
    })

    const pending = createOnceWait({ name: 'Pending future wait', by: now + 4 * HOUR })

    const running = createOnceWait({ name: 'Running wait', by: now + 1_000 })
    const activeRun = store.parts.automations.createAutomationRun(running, now)
    store.parts.automations.updateAutomationRun({
      runId: activeRun.id,
      status: 'dispatched',
      sessionKind: 'chat',
      chatSessionId: 'chat-1'
    })

    const recurring = store.createAutomation({
      name: 'Daily digest',
      prompt: 'Summarize updates',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'folder:fw-1',
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: now - HOUR,
      enabled: false,
      bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
    })

    vi.setSystemTime(now + 2 * HOUR)
    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: vi.fn(async () => ({ workspaceId: 'wt-1', terminalSessionId: 'tab-1' })),
        available: () => true
      }
    })
    service.start()
    try {
      await vi.advanceTimersByTimeAsync(TICK_MS)
    } finally {
      service.stop()
    }

    const byId = new Map(store.listAutomations().map((entry) => [entry.id, entry]))
    expect(byId.get(finished.id)?.archivedReason).toBe('finished')
    expect(byId.get(finished.id)?.archivedAt).toBeTypeOf('number')
    expect(byId.get(finished.id)?.enabled).toBe(false)
    // Run history stays preserved for archived audit trail.
    expect(store.listAutomationRuns(finished.id)).toHaveLength(1)

    expect(byId.get(cancelled.id)?.archivedReason).toBe('cancelled')
    expect(byId.get(cancelled.id)?.archivedAt).toBeTypeOf('number')

    expect(byId.get(expiredSkipped.id)?.archivedReason).toBe('expired')
    expect(byId.get(expiredSkipped.id)?.archivedAt).toBeTypeOf('number')

    expect(byId.get(pending.id)?.archivedAt).toBeUndefined()
    expect(byId.get(pending.id)?.enabled).toBe(true)

    expect(byId.get(running.id)?.archivedAt).toBeUndefined()
    expect(byId.get(recurring.id)?.archivedAt).toBeUndefined()

    const activeWaits = pendingWaits(
      store.listAutomations(),
      store.listAutomationRunsByAutomation(store.listAutomations().map((a) => a.id))
    )
    expect(activeWaits.map((entry) => entry.id)).toEqual([pending.id])
  })

  it('bulk-archives 220 accumulated ended waits idempotently while strictly preserving pending, running, and recurring entries', async () => {
    const now = Date.now()
    const endedIds: string[] = []
    for (let i = 0; i < 80; i += 1) {
      const wait = createOnceWait({ name: `Finished ${i}`, by: now + HOUR })
      const run = store.parts.automations.createAutomationRun(wait, now - 1_000)
      store.parts.automations.updateAutomationRun({ runId: run.id, status: 'completed' })
      endedIds.push(wait.id)
    }
    for (let i = 0; i < 70; i += 1) {
      const wait = createOnceWait({ name: `Cancelled ${i}`, by: now + 5 * HOUR, enabled: false })
      endedIds.push(wait.id)
    }
    const later = now + 2 * HOUR
    for (let i = 0; i < 70; i += 1) {
      const wait = createOnceWait({ name: `Expired ${i}`, by: now + 1_000 })
      const run = store.parts.automations.createAutomationRun(wait, now - 500)
      store.parts.automations.updateAutomationRun({
        runId: run.id,
        status: 'dispatch_failed',
        error: AUTOMATION_RUN_CANCELLED_ERROR
      })
      endedIds.push(wait.id)
    }

    const pending = createOnceWait({ name: 'Upcoming check', by: later + 6 * HOUR })
    const running = createOnceWait({ name: 'In-flight check', by: now + 1_000 })
    const activeRun = store.parts.automations.createAutomationRun(running, now)
    store.parts.automations.updateAutomationRun({ runId: activeRun.id, status: 'dispatched' })
    const recurring = store.createAutomation({
      name: 'Hourly check',
      prompt: 'Check health',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'folder:fw-1',
      timezone: 'UTC',
      rrule: 'FREQ=HOURLY',
      dtstart: now - HOUR,
      enabled: true,
      bot: { botId: 'bot-1', runsIn: 'chat', resultsTo: 'chat' }
    })

    const first = await archiveEndedOnceWaits({
      automations: store.listAutomations(),
      listRunsByAutomation: (ids) => store.listAutomationRunsByAutomation(ids),
      updateMany: async (batch) => store.updateAutomations(batch),
      now: later,
      botId: 'bot-1',
      // Explicitly include protected ids to verify the host refuses to archive them.
      automationIds: [...endedIds, pending.id, running.id, recurring.id]
    })

    expect(first.archivedCount).toBe(220)
    expect(first.archivedIds).toHaveLength(220)
    expect(first.preservedCount).toBe(3)

    const byId = new Map(store.listAutomations().map((entry) => [entry.id, entry]))
    expect(byId.get(pending.id)?.archivedAt).toBeUndefined()
    expect(byId.get(running.id)?.archivedAt).toBeUndefined()
    expect(byId.get(recurring.id)?.archivedAt).toBeUndefined()
    for (const id of endedIds) {
      expect(byId.get(id)?.archivedAt).toBe(later)
      expect(byId.get(id)?.enabled).toBe(false)
    }

    // Repeat call is idempotent.
    const second = await archiveEndedOnceWaits({
      automations: store.listAutomations(),
      listRunsByAutomation: (ids) => store.listAutomationRunsByAutomation(ids),
      updateMany: async (batch) => store.updateAutomations(batch),
      now: later + 1_000,
      botId: 'bot-1'
    })
    expect(second.archivedCount).toBe(0)
    expect(second.archivedIds).toEqual([])
  })

  it('refuses automation.archiveEndedWaits from a read-only look-around or unauthorized caller and executes for the owner', async () => {
    const method = AUTOMATION_METHODS.find((entry) => entry.name === 'automation.archiveEndedWaits')
    expect(method?.share).toBe('not-shared')
    expect(method?.callers.teammate).toBe('refused')

    const now = Date.now()
    const ended = createOnceWait({ name: 'Done wait', by: now + HOUR, enabled: false })
    const pending = createOnceWait({ name: 'Live wait', by: now + 4 * HOUR })
    const updateMany = vi.fn(async (batch: Parameters<typeof store.updateAutomations>[0]) =>
      store.updateAutomations(batch)
    )
    const makeDeps = (authorized: boolean): ArchiveEndedWaitsRpcDeps => ({
      listForScope: () => ({ automations: store.listAutomations(), items: [] }),
      listRunsByAutomation: (ids) => store.listAutomationRunsByAutomation(ids),
      updateMany,
      isLookAroundCaller: (sessionId) => sessionId === 'look-session',
      assertCallerMayArchive: async () => {
        if (!authorized) {
          throw new Error('Only the owner, or somebody with full access, can archive ended waits.')
        }
      }
    })

    await expect(
      runArchiveEndedWaits({
        params: { botId: 'bot-1', callerSessionId: 'look-session' },
        caller: 'look-session',
        userDataPath: () => testState.dir,
        deps: makeDeps(true)
      })
    ).rejects.toThrow(LOOK_AROUND_REFUSAL)
    expect(updateMany).not.toHaveBeenCalled()

    await expect(
      runArchiveEndedWaits({
        params: { botId: 'bot-1' },
        caller: 'member-chat',
        userDataPath: () => testState.dir,
        deps: makeDeps(false)
      })
    ).rejects.toThrow('Only the owner')
    expect(updateMany).not.toHaveBeenCalled()

    const accepted = await runArchiveEndedWaits({
      params: { botId: 'bot-1' },
      caller: undefined,
      userDataPath: () => testState.dir,
      deps: makeDeps(true)
    })
    expect(accepted).toEqual({
      archivedIds: [ended.id],
      archivedCount: 1,
      preservedCount: 1,
      failedIds: [],
      failedCount: 0
    })
    const refreshed = new Map(store.listAutomations().map((entry) => [entry.id, entry]))
    expect(refreshed.get(ended.id)?.archivedReason).toBe('cancelled')
    expect(refreshed.get(pending.id)?.archivedAt).toBeUndefined()
  })

  it('preserves enabled overdue unclaimed bot waits and reports failed batch entries without discarding successes', async () => {
    const now = Date.now()
    const overdueUnclaimed = createOnceWait({ name: 'Overdue awaiting wake-up', by: now + 1_000 })
    const disabledOk = createOnceWait({ name: 'Disabled ok', by: now + HOUR, enabled: false })
    const disabledFenced = createOnceWait({
      name: 'Disabled fenced',
      by: now + HOUR,
      enabled: false
    })
    const later = now + 60_000

    const mixed = await archiveEndedOnceWaits({
      automations: store.listAutomations(),
      listRunsByAutomation: (ids) => store.listAutomationRunsByAutomation(ids),
      updateMany: async (batch) =>
        batch.map((entry) => {
          if (entry.id === disabledFenced.id) {
            return { id: entry.id, error: new Error('Automation is fenced to remote host.') }
          }
          const [written] = store.updateAutomations([entry])
          return written ?? { id: entry.id, error: new Error('missing') }
        }),
      now: later,
      botId: 'bot-1'
    })

    expect(mixed.archivedIds).toEqual([disabledOk.id])
    expect(mixed.archivedCount).toBe(1)
    expect(mixed.preservedCount).toBe(1)
    expect(mixed.failedIds).toEqual([disabledFenced.id])
    expect(mixed.failedCount).toBe(1)
    expect(mixed.error).toContain('fenced')

    const byId = new Map(store.listAutomations().map((entry) => [entry.id, entry]))
    expect(byId.get(overdueUnclaimed.id)?.enabled).toBe(true)
    expect(byId.get(overdueUnclaimed.id)?.archivedAt).toBeUndefined()
    expect(byId.get(disabledOk.id)?.archivedReason).toBe('cancelled')
    expect(byId.get(disabledFenced.id)?.archivedAt).toBeUndefined()
  })

  it('preserves the cancelled archive reason when settling a cancelled one-time wait via waitEndEffects', async () => {
    const now = Date.now()
    const cancelledWait = createOnceWait({ name: 'Cancelled wait', by: now + HOUR })
    const run = store.parts.automations.createAutomationRun(cancelledWait, now - 1_000)
    store.parts.automations.updateAutomationRun({
      runId: run.id,
      status: 'dispatch_failed',
      ...automationRunFailure('runCancelled')
    })

    const settled: { id: string; reason: string }[] = []
    const effects = waitEndEffects(
      {
        parts: {
          commands: {
            automations: {
              show: (id) => {
                const found = store.listAutomations().find((entry) => entry.id === id)
                if (!found) {
                  throw new Error('not found')
                }
                return found
              },
              listRuns: (id) => store.listAutomationRuns(id),
              removeEndedWait: async (id) => ({ removed: true, id })
            }
          },
          bots: {
            botItems: { waitEnded: async () => undefined }
          }
        }
      },
      async () => undefined,
      async (id, reason) => {
        settled.push({ id, reason })
        return { removed: true, id }
      }
    )

    await effects.remove(cancelledWait.id)
    expect(settled).toEqual([{ id: cancelledWait.id, reason: 'cancelled' }])
  })

  it('skips and preserves a wait that is concurrently re-enabled while authorization awaits', async () => {
    const now = Date.now()
    const toggledWait = createOnceWait({
      name: 'Re-enabled during auth',
      by: now + 2 * HOUR,
      enabled: false
    })
    const updateMany = vi.fn(async (batch: Parameters<typeof store.updateAutomations>[0]) =>
      store.updateAutomations(batch)
    )

    const result = await runArchiveEndedWaits({
      params: { botId: 'bot-1' },
      caller: undefined,
      userDataPath: () => testState.dir,
      deps: {
        listForScope: () => ({ automations: store.listAutomations(), items: [] }),
        listRunsByAutomation: (ids) => store.listAutomationRunsByAutomation(ids),
        updateMany,
        isLookAroundCaller: () => false,
        assertCallerMayArchive: async () => {
          // Concurrent update re-enables the wait before auth finishes.
          store.updateAutomation(toggledWait.id, { enabled: true })
        }
      }
    })

    expect(updateMany).not.toHaveBeenCalled()
    expect(result).toEqual({
      archivedIds: [],
      archivedCount: 0,
      preservedCount: 1,
      failedIds: [],
      failedCount: 0
    })
    const live = store.listAutomations().find((entry) => entry.id === toggledWait.id)
    expect(live?.enabled).toBe(true)
    expect(live?.archivedAt).toBeUndefined()
  })

  it('launches an enabled unclaimed non-bot wait at its explicit deadline instead of auto-archiving it, and preserves it in bulk cleanup', async () => {
    const now = Date.now()
    const makeNonBotWait = (id: string, name: string, once: Automation['once']): Automation => ({
      id,
      name,
      prompt: 'Run deadline check',
      agentId: 'claude',
      projectId: 'r1',
      executionTargetType: 'local',
      executionTargetId: 'local',
      schedulerOwner: 'local_host_service',
      workspaceMode: 'existing',
      workspaceId: 'wt-1',
      baseBranch: null,
      timezone: 'UTC',
      ...EVENT_ONLY_SCHEDULE,
      enabled: true,
      nextRunAt: EVENT_ONLY_SCHEDULE.dtstart,
      missedRunPolicy: 'run_once_within_grace',
      missedRunGraceMinutes: 720,
      createdAt: now,
      updatedAt: now,
      once
    })

    const explicitNonBot = makeNonBotWait('nb-explicit', 'Non-bot deadline wait', {
      by: now + 1_000
    })
    const undatedNonBot = makeNonBotWait('nb-undated', 'Non-bot undated wait', {})
    const nonBotRecords = new Map<string, Automation>([
      [explicitNonBot.id, explicitNonBot],
      [undatedNonBot.id, undatedNonBot]
    ])

    // Bulk cleanup after both horizons preserves the explicit-deadline wait and archives the undated one.
    const bulkResult = await archiveEndedOnceWaits({
      automations: [...nonBotRecords.values()],
      listRunsByAutomation: () => new Map(),
      updateMany: async (batch) =>
        batch.map((entry) => {
          const current = nonBotRecords.get(entry.id)
          if (!current) {
            return { id: entry.id, error: new Error('not found') }
          }
          const updated: Automation = { ...current, ...entry.updates }
          nonBotRecords.set(entry.id, updated)
          return { id: entry.id, automation: updated }
        }),
      now: now + WAIT_EXPIRY_MS + HOUR
    })
    expect(bulkResult.archivedIds).toEqual([undatedNonBot.id])
    expect(bulkResult.archivedCount).toBe(1)
    expect(bulkResult.preservedCount).toBe(1)
    expect(nonBotRecords.get(explicitNonBot.id)?.enabled).toBe(true)
    expect(nonBotRecords.get(explicitNonBot.id)?.archivedAt).toBeUndefined()
    expect(nonBotRecords.get(undatedNonBot.id)?.archivedReason).toBe('expired')

    // Scheduler pass launches the explicit-deadline non-bot wait instead of archiving it before runOnceDue.
    const liveWait = makeNonBotWait('nb-launch', 'Non-bot deadline launch', { by: now + 1_000 })
    const runs: AutomationRun[] = []
    const archivedCalls: string[] = []
    const launchedIds: string[] = []
    const ctx: AutomationTriggerRunContext = {
      store: {
        listAutomations: () => [liveWait],
        listAutomationRuns: () => runs,
        listAutomationRunsByAutomation: () => new Map([[liveWait.id, runs]]),
        parts: {
          automations: {
            getLatestAutomationOccurrence: () => null,
            getAutomationScheduleSpreadMs: () => 0
          }
        }
      },
      runs: {
        createRun: async (automation, scheduledFor, trigger = 'scheduled') => {
          const run: AutomationRun = {
            id: `run-${runs.length + 1}`,
            automationId: automation.id,
            title: automation.name,
            scheduledFor,
            trigger,
            workspaceId: automation.workspaceId,
            sessionKind: 'terminal',
            chatSessionId: null,
            terminalSessionId: null,
            outputSnapshot: null,
            usage: null,
            error: null,
            startedAt: scheduledFor,
            dispatchedAt: scheduledFor,
            createdAt: scheduledFor,
            status: 'pending'
          }
          runs.push(run)
          return run
        },
        repeatSkip: async () => null,
        foldEvent: async () => null,
        updateRun: async () => {
          throw new Error('unexpected updateRun')
        },
        commitRun: async () => {
          throw new Error('unexpected commitRun')
        },
        advanceNextRun: async () => liveWait
      },
      wakeGateDelayMs: 0,
      inLane: (_id, operation) => operation(),
      resolveTarget: () => ({ ok: false, error: 'none' }),
      describeRefusal: async () => null,
      dispatch: async () => {
        throw new Error('unexpected dispatch')
      },
      launch: (automation) => {
        launchedIds.push(automation.id)
      },
      once: null,
      archiveOnceWait: async (automationId) => {
        archivedCalls.push(automationId)
        return true
      }
    }

    await runDueAutomations({
      ctx,
      now: now + 2_000,
      isActive: () => true,
      captureTarget: (listed) => listed
    })

    expect(archivedCalls).toEqual([])
    expect(launchedIds).toEqual([liveWait.id])
  })

  it('authorizes waits with distinct viaAccount or role separately so an owned wait cannot admit an unowned wait', async () => {
    const now = Date.now()
    const createBotWaitWithTarget = (name: string, bot: AutomationBotTarget) =>
      store.createAutomation({
        name,
        prompt: 'Check status',
        agentId: 'claude',
        projectId: 'r1',
        workspaceMode: 'existing',
        workspaceId: 'folder:fw-1',
        timezone: 'UTC',
        ...EVENT_ONLY_SCHEDULE,
        enabled: false,
        bot,
        once: { by: now + HOUR }
      })

    const callerPerson: BotRequestPerson = {
      kind: 'person',
      source: 'orca',
      userId: 'acct-caller',
      workspaceId: null,
      role: 'member'
    }

    // Case 1: same Slack login (source, workspaceId, userId, relayed) but different viaAccount.
    const ownedByViaAccount = createBotWaitWithTarget('Owned viaAccount', {
      botId: 'bot-1',
      runsIn: 'chat',
      resultsTo: 'chat',
      isFor: {
        kind: 'person',
        source: 'slack',
        workspaceId: 'T1',
        userId: 'U1',
        role: 'member',
        viaAccount: 'acct-caller'
      }
    })
    const unownedByViaAccount = createBotWaitWithTarget('Unowned viaAccount', {
      botId: 'bot-1',
      runsIn: 'chat',
      resultsTo: 'chat',
      isFor: {
        kind: 'person',
        source: 'slack',
        workspaceId: 'T1',
        userId: 'U1',
        role: 'member',
        viaAccount: 'acct-other'
      }
    })

    const viaChecked: (AutomationBotTarget | undefined)[] = []
    const viaUpdateMany = vi.fn(async (batch: Parameters<typeof store.updateAutomations>[0]) =>
      store.updateAutomations(batch)
    )
    await expect(
      runArchiveEndedWaits({
        params: { botId: 'bot-1', automationIds: [ownedByViaAccount.id, unownedByViaAccount.id] },
        caller: 'member-chat',
        userDataPath: () => testState.dir,
        deps: {
          listForScope: () => ({
            automations: [ownedByViaAccount, unownedByViaAccount],
            items: []
          }),
          listRunsByAutomation: (ids) => store.listAutomationRunsByAutomation(ids),
          updateMany: viaUpdateMany,
          isLookAroundCaller: () => false,
          assertCallerMayArchive: async (bot) => {
            viaChecked.push(bot)
            if (!bot || !isTheirs(bot, callerPerson)) {
              throw new Error(
                'Only the owner, or somebody with full access, can archive ended waits.'
              )
            }
          }
        }
      })
    ).rejects.toThrow('Only the owner')
    expect(viaChecked).toHaveLength(2)
    expect(viaUpdateMany).not.toHaveBeenCalled()
    expect(
      store.listAutomations().find((entry) => entry.id === unownedByViaAccount.id)?.archivedAt
    ).toBeUndefined()

    // Case 2: same Slack login and viaAccount but different role ('member' vs 'owner').
    const unownedByRole = createBotWaitWithTarget('Unowned owner role', {
      botId: 'bot-1',
      runsIn: 'chat',
      resultsTo: 'chat',
      isFor: {
        kind: 'person',
        source: 'slack',
        workspaceId: 'T1',
        userId: 'U1',
        role: 'owner',
        viaAccount: 'acct-caller'
      }
    })
    const roleChecked: (AutomationBotTarget | undefined)[] = []
    const roleUpdateMany = vi.fn(async (batch: Parameters<typeof store.updateAutomations>[0]) =>
      store.updateAutomations(batch)
    )
    await expect(
      runArchiveEndedWaits({
        params: { botId: 'bot-1', automationIds: [ownedByViaAccount.id, unownedByRole.id] },
        caller: 'member-chat',
        userDataPath: () => testState.dir,
        deps: {
          listForScope: () => ({
            automations: [ownedByViaAccount, unownedByRole],
            items: []
          }),
          listRunsByAutomation: (ids) => store.listAutomationRunsByAutomation(ids),
          updateMany: roleUpdateMany,
          isLookAroundCaller: () => false,
          assertCallerMayArchive: async (bot) => {
            roleChecked.push(bot)
            if (!bot || !isTheirs(bot, callerPerson)) {
              throw new Error(
                'Only the owner, or somebody with full access, can archive ended waits.'
              )
            }
          }
        }
      })
    ).rejects.toThrow('Only the owner')
    expect(roleChecked).toHaveLength(2)
    expect(roleUpdateMany).not.toHaveBeenCalled()
    expect(
      store.listAutomations().find((entry) => entry.id === unownedByRole.id)?.archivedAt
    ).toBeUndefined()

    // Case 3: matching on every ownership field deduplicates to one auth check and archives both.
    const ownedDuplicate = createBotWaitWithTarget('Owned duplicate', {
      botId: 'bot-1',
      runsIn: 'chat',
      resultsTo: 'chat',
      isFor: {
        kind: 'person',
        source: 'slack',
        workspaceId: 'T1',
        userId: 'U1',
        role: 'member',
        viaAccount: 'acct-caller'
      }
    })
    const dedupChecked: (AutomationBotTarget | undefined)[] = []
    const dedupResult = await runArchiveEndedWaits({
      params: { botId: 'bot-1', automationIds: [ownedByViaAccount.id, ownedDuplicate.id] },
      caller: 'member-chat',
      userDataPath: () => testState.dir,
      deps: {
        listForScope: () => ({ automations: store.listAutomations(), items: [] }),
        listRunsByAutomation: (ids) => store.listAutomationRunsByAutomation(ids),
        updateMany: async (batch) => store.updateAutomations(batch),
        isLookAroundCaller: () => false,
        assertCallerMayArchive: async (bot) => {
          dedupChecked.push(bot)
          if (!bot || !isTheirs(bot, callerPerson)) {
            throw new Error(
              'Only the owner, or somebody with full access, can archive ended waits.'
            )
          }
        }
      }
    })
    expect(dedupChecked).toHaveLength(1)
    expect(dedupResult.archivedCount).toBe(2)
    expect(new Set(dedupResult.archivedIds)).toEqual(
      new Set([ownedByViaAccount.id, ownedDuplicate.id])
    )
  })
})
