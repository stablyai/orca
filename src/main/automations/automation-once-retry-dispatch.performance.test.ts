// Perf contract for STA-25465 (regression from #62075): a retried one-time bot event wait whose
// dispatch stalls (or whose lane is held by a stalled manual Run now) must not block unrelated
// scheduled automations on the same pass or starve later scheduler ticks, and overlapping ticks
// must not double-dispatch an in-flight retry.
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { makeTestBot } from '../bots/core/bot.test-fixture'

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
const BOT_ID = 'bot-1'

async function createRetryAndScheduledFixture() {
  vi.setSystemTime(new Date('2026-12-09T08:00:30Z'))
  const store = await createStore()
  store.addRepo({
    id: 'r1',
    path: '/repo',
    displayName: 'test',
    badgeColor: '#fff',
    addedAt: 1
  })
  const home: FolderWorkspace = {
    id: 'f1',
    projectGroupId: 'g1',
    name: 'Bot',
    folderPath: '/bot-home',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
  vi.spyOn(store, 'getBots').mockReturnValue([makeTestBot({ id: BOT_ID, folderWorkspaceId: 'f1' })])
  vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([home])

  // Named to sort ahead of the scheduled automation in store.listAutomations() order.
  const eventAt = Date.now()
  const eventWait = store.createAutomation({
    name: 'A: PR CI wait',
    prompt: 'Read the PR fresh.',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    ...EVENT_ONLY_SCHEDULE,
    bot: {
      botId: BOT_ID,
      runsIn: 'chat',
      chat: { sessionId: 'item-chat' },
      resultsTo: 'chat'
    },
    on: [
      {
        id: 'ci_finished',
        source: 'github',
        event: 'ci_finished',
        subject: 'stablyai/orca#62075'
      }
    ],
    once: { by: eventAt + 2 * HOUR }
  })
  const failedAttempt = store.parts.automations.createAutomationRun(eventWait, eventAt, 'event', {
    triggerId: 'ci_finished',
    source: 'github',
    event: 'ci_finished',
    key: 'ci-retry-1',
    subject: 'stablyai/orca#62075',
    occurredAt: eventAt
  })
  store.parts.automations.updateAutomationRun({
    runId: failedAttempt.id,
    status: 'dispatch_failed',
    sessionKind: 'chat',
    chatSessionId: 'item-chat',
    launchedAt: eventAt,
    notStarted: true,
    retryableStartFailure: true,
    error: "Orca can't reach this chat's agent"
  })

  const scheduled = store.createAutomation({
    name: 'Z: Every minute check',
    prompt: 'Check status',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: '* * * * *',
    dtstart: new Date('2026-12-09T08:00:00Z').getTime()
  })

  return { store, eventWait, failedAttempt, scheduled }
}

describe('retried one-time bot event wait dispatch isolation (STA-25465)', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-once-retry-dispatch-perf-'))
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('dispatches unrelated scheduled automations and subsequent ticks while a retried event wait is in flight, without double-dispatching the retry', async () => {
    const { store, eventWait, failedAttempt, scheduled } = await createRetryAndScheduledFixture()

    let retryDispatches = 0
    let scheduledLaunches = 0
    let releaseRetry!: () => void
    const retryGate = new Promise<void>((resolve) => {
      releaseRetry = resolve
    })

    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: vi.fn(async () => {
          scheduledLaunches += 1
          return { workspaceId: 'r1::wt1', terminalSessionId: `tab-${scheduledLaunches}` }
        }),
        available: () => true
      },
      botDispatcher: async () => {
        retryDispatches += 1
        await retryGate
        return {
          sessionKind: 'chat',
          chatSessionId: 'item-chat',
          workspaceId: 'f1',
          terminalSessionId: null,
          completion: Promise.resolve({ status: 'completed', outputSnapshot: null })
        }
      }
    })

    service.start()
    try {
      // 08:01:30 — event wait is still in 2-minute backoff; scheduled automation runs 08:01.
      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => expect(scheduledLaunches).toBe(1))
      expect(retryDispatches).toBe(0)

      // 08:02:30 — event wait retry starts and stalls on retryGate; scheduled automation must still
      // dispatch 08:02 on the same pass without waiting for retryGate.
      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => {
        expect(retryDispatches).toBe(1)
        expect(scheduledLaunches).toBe(2)
      })

      // 08:03:30 — while retryGate is STILL held, the next scheduler tick must run on time and
      // dispatch 08:03 without double-dispatching the in-flight event-wait retry.
      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => expect(scheduledLaunches).toBe(3))
      expect(retryDispatches).toBe(1)
      expect(
        store.listAutomationRuns(eventWait.id).filter((run) => run.id !== failedAttempt.id)
      ).toHaveLength(1)

      const scheduledMinutes = store
        .listAutomationRuns(scheduled.id)
        .map((run) => new Date(run.scheduledFor).toISOString().slice(11, 16))
        .sort()
      expect(scheduledMinutes).toEqual(['08:01', '08:02', '08:03'])

      // Releasing the stalled retry lets it finish cleanly.
      releaseRetry()
      await vi.waitFor(() => {
        expect(
          store.listAutomationRuns(eventWait.id).some((run) => run.status === 'completed')
        ).toBe(true)
      })
    } finally {
      releaseRetry()
      service.stop()
    }
  })

  it('skips entering a retry-ready wait lane while a manual Run now launch is in flight, then retries once it settles', async () => {
    const { store, eventWait } = await createRetryAndScheduledFixture()

    let scheduledLaunches = 0
    const botTriggers: string[] = []
    let releaseManual!: () => void
    const manualGate = new Promise<void>((resolve) => {
      releaseManual = resolve
    })

    const service = new AutomationService(store, {
      terminalLauncher: {
        launch: vi.fn(async () => {
          scheduledLaunches += 1
          return { workspaceId: 'r1::wt1', terminalSessionId: `tab-${scheduledLaunches}` }
        }),
        available: () => true
      },
      botDispatcher: async ({ run }) => {
        botTriggers.push(run.trigger)
        if (run.trigger === 'manual') {
          await manualGate
        }
        return {
          sessionKind: 'chat',
          chatSessionId: 'item-chat',
          workspaceId: 'f1',
          terminalSessionId: null,
          completion: Promise.resolve({ status: 'completed', outputSnapshot: null })
        }
      }
    })

    service.start()
    try {
      // 08:01:30 — scheduled runs 08:01; user triggers Run now on the wait, holding its lane.
      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => expect(scheduledLaunches).toBe(1))

      await service.runNow(eventWait.id)
      await vi.waitFor(() => expect(botTriggers).toEqual(['manual']))

      // 08:02:30 — wait retry is ready, but its lane is held by the manual launch; scheduled 08:02
      // must still dispatch without blocking on the wait's lane.
      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => expect(scheduledLaunches).toBe(2))
      expect(botTriggers).toEqual(['manual'])

      // Once the manual launch settles and releases the lane, the next tick dispatches the event retry.
      releaseManual()
      await vi.waitFor(() =>
        expect(
          store
            .listAutomationRuns(eventWait.id)
            .some((run) => run.trigger === 'manual' && run.status === 'completed')
        ).toBe(true)
      )

      await vi.advanceTimersByTimeAsync(TICK_MS)
      await vi.waitFor(() => {
        expect(botTriggers).toEqual(['manual', 'event'])
        expect(scheduledLaunches).toBe(3)
        expect(
          store
            .listAutomationRuns(eventWait.id)
            .some((run) => run.trigger === 'event' && run.status === 'completed')
        ).toBe(true)
      })
    } finally {
      releaseManual()
      service.stop()
    }
  })
})
