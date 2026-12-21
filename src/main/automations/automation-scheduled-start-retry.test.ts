import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AutomationService } from './automation-service'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { isFinalAutomationRunStatus } from '../../shared/automations/history/automation-run'
import { makeTestBot } from '../bots/bot.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const HOUR = 3_600_000
const BOT_ID = 'bot-a'

type Attempt = { status: 'completed' | 'dispatch_failed'; retryable: boolean }

async function dailyBotAutomation(attempts: readonly Attempt[]) {
  vi.setSystemTime(new Date('2026-12-09T00:00:00Z'))
  const store = await createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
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
  const automation = store.createAutomation({
    name: 'Daily report',
    prompt: 'Write the daily report.',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: '0 9 * * *',
    dtstart: Date.now() - 24 * HOUR,
    bot: { botId: BOT_ID, runsIn: 'chat', chat: { sessionId: 'home-chat' }, resultsTo: 'chat' }
  })
  // The schedule reads the host's wall clock, so take the slot it chose and start just before it.
  const slot = automation.nextRunAt
  vi.setSystemTime(slot - 30_000)
  let dispatches = 0
  const service = new AutomationService(store, {
    terminalLauncher: {
      launch: vi.fn(async () => ({ workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' })),
      available: () => true
    },
    botDispatcher: async () => {
      const attempt = attempts[Math.min(dispatches, attempts.length - 1)]!
      dispatches += 1
      return {
        sessionKind: 'chat',
        chatSessionId: 'home-chat',
        workspaceId: 'f1',
        terminalSessionId: null,
        completion: Promise.resolve({
          status: attempt.status,
          outputSnapshot: null,
          ...(attempt.status === 'dispatch_failed'
            ? { notStarted: true as const, error: "Claude couldn't start." }
            : {}),
          ...(attempt.retryable ? { retryableStartFailure: true as const } : {})
        })
      }
    }
  })
  const runs = () =>
    store
      .listAutomationRuns(automation.id)
      .map((run) => ({ scheduledFor: run.scheduledFor, status: run.status }))
      .toReversed()
  // A launch awaits real I/O, so each tick lets every run settle before time moves on.
  const runFor = async (ms: number) => {
    service.start()
    for (let elapsed = 0; elapsed < ms; elapsed += 60_000) {
      await vi.advanceTimersByTimeAsync(60_000)
      await vi.waitFor(() =>
        expect(runs().every((run) => isFinalAutomationRunStatus(run.status))).toBe(true)
      )
    }
  }
  return { service, runs, slot, runFor, dispatches: () => dispatches }
}

const failedToStart: Attempt = { status: 'dispatch_failed', retryable: true }

describe('a scheduled run that fails to start transiently', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-scheduled-start-retry-'))
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('tries the same slot again with backoff until it starts', async () => {
    const { service, runs, slot, runFor, dispatches } = await dailyBotAutomation([
      failedToStart,
      failedToStart,
      { status: 'completed', retryable: false }
    ])
    try {
      await runFor(2 * HOUR)
      expect(dispatches()).toBe(3)
      expect(runs()).toEqual([
        { scheduledFor: slot, status: 'dispatch_failed' },
        { scheduledFor: slot, status: 'dispatch_failed' },
        { scheduledFor: slot, status: 'completed' }
      ])
    } finally {
      service.stop()
    }
  })

  it('stops after five tries of one slot', async () => {
    const { service, runs, slot, runFor, dispatches } = await dailyBotAutomation([failedToStart])
    try {
      await runFor(4 * HOUR)
      expect(dispatches()).toBe(5)
      expect(new Set(runs().map((run) => run.scheduledFor))).toEqual(new Set([slot]))
    } finally {
      service.stop()
    }
  })

  it('never retries a failure that is not transient', async () => {
    const { service, runs, runFor, dispatches } = await dailyBotAutomation([
      { status: 'dispatch_failed', retryable: false }
    ])
    try {
      await runFor(4 * HOUR)
      expect(runs()).toHaveLength(1)
      expect(dispatches()).toBe(1)
    } finally {
      service.stop()
    }
  })
})
