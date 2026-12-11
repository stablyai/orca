import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { AutomationService } from './automation-service'
import { AutomationRetryableStartError } from './launch/automation-launch'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const TICK_MS = 60_000
// 2026-11-10 10:30:00 America/Los_Angeles (PST, UTC-8) = 2026-11-10T18:30:00.000Z.
const LA_1030_EPOCH = 1_794_335_400_000
const LA_1055_02_EPOCH = 1_794_336_902_000

describe.skipIf(process.platform === 'win32')('AutomationService precheck run identity', () => {
  let workDir: string

  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-precheck-identity-store-'))
    workDir = mkdtempSync(join(tmpdir(), 'orca-precheck-identity-work-'))
    // Fake only Date and setInterval so real precheck child processes and waitFor timers run normally.
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    rmSync(testState.dir, { recursive: true, force: true })
    rmSync(workDir, { recursive: true, force: true })
  })

  function addTestRepo(store: Awaited<ReturnType<typeof createStore>>) {
    store.addRepo({
      id: 'r1',
      path: workDir,
      displayName: 'test',
      badgeColor: '#fff',
      addedAt: 1
    })
  }

  it('passes the 10:30 America/Los_Angeles slot epoch to a late-starting precheck within grace', async () => {
    vi.setSystemTime(LA_1030_EPOCH - 10 * 60_000)
    const store = await createStore()
    addTestRepo(store)
    const outFile = join(workDir, 'slot.txt')
    const automation = store.createAutomation({
      name: 'LA slot filter',
      prompt: 'Check',
      precheck: {
        command: `printf '%s' "$ORCA_AUTOMATION_SCHEDULED_FOR" > "${outFile}"`,
        timeoutSeconds: 10
      },
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: `r1::${workDir}`,
      timezone: 'America/Los_Angeles',
      timezoneExplicit: true,
      rrule: '0,30 10,14,20 * * *',
      dtstart: LA_1030_EPOCH - 60 * 60_000,
      missedRunGraceMinutes: 30
    })
    const launch = vi.fn(async () => ({
      workspaceId: `r1::${workDir}`,
      terminalSessionId: 'tab-1'
    }))
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true }
    })

    vi.setSystemTime(LA_1055_02_EPOCH)
    service.start()
    try {
      await vi.waitFor(() => {
        expect(existsSync(outFile)).toBe(true)
        expect(launch).toHaveBeenCalledTimes(1)
      })
      expect(readFileSync(outFile, 'utf8')).toBe('1794335400000')
      const [run] = store.listAutomationRuns(automation.id)
      expect(run.scheduledFor).toBe(LA_1030_EPOCH)
    } finally {
      service.stop()
    }
  })

  it('keeps a row settled without launching when settled while the precheck is blocked on a FIFO', async () => {
    vi.setSystemTime(LA_1030_EPOCH - 10 * 60_000)
    const store = await createStore()
    addTestRepo(store)
    const fifoPath = join(workDir, 'gate.fifo')
    const startedFlag = join(workDir, 'started.flag')
    execFileSync('mkfifo', [fifoPath])
    const automation = store.createAutomation({
      name: 'Blocked precheck',
      prompt: 'Check',
      precheck: {
        command: `touch "${startedFlag}" && read _ < "${fifoPath}"`,
        timeoutSeconds: 10
      },
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: `r1::${workDir}`,
      timezone: 'America/Los_Angeles',
      timezoneExplicit: true,
      rrule: '0,30 10,14,20 * * *',
      dtstart: LA_1030_EPOCH - 60 * 60_000,
      missedRunGraceMinutes: 30
    })
    const launch = vi.fn(async () => ({
      workspaceId: `r1::${workDir}`,
      terminalSessionId: 'tab-1'
    }))
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true }
    })

    vi.setSystemTime(LA_1055_02_EPOCH)
    service.start()
    try {
      await vi.waitFor(() => {
        expect(existsSync(startedFlag)).toBe(true)
      })
      const [run] = store.listAutomationRuns(automation.id)
      expect(run.status).toBe('dispatching')

      // Settle the row without deleting the automation (deleteAutomation removes run rows).
      store.updateAutomationRun({
        runId: run.id,
        status: 'dispatch_failed',
        error: 'settled'
      })
      writeFileSync(fifoPath, 'go\n')

      // Wait for the lane to drain after the precheck exits.
      await service.runInAutomationLane(automation.id, async () => undefined)

      const [after] = store.listAutomationRuns(automation.id)
      expect(after.status).toBe('dispatch_failed')
      expect(after.error).toBe('settled')
      expect(after.launchedAt).toBeUndefined()
      expect(launch).not.toHaveBeenCalled()
    } finally {
      service.stop()
    }
  })

  it('gives a restart catch-up run its original run ID and slot, and preserves the slot across a transient once-wait retry', async () => {
    // 1. Restart catch-up on a held pending scheduled row: same run ID and slot.
    vi.setSystemTime(LA_1030_EPOCH + 5 * 60_000)
    const store = await createStore()
    addTestRepo(store)
    const catchUpFile = join(workDir, 'catch-up.txt')
    const recurring = store.createAutomation({
      name: 'Held across restart',
      prompt: 'Check',
      precheck: {
        command: `printf '%s|%s' "$ORCA_AUTOMATION_RUN_ID" "$ORCA_AUTOMATION_SCHEDULED_FOR" > "${catchUpFile}"`,
        timeoutSeconds: 10
      },
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: `r1::${workDir}`,
      timezone: 'America/Los_Angeles',
      timezoneExplicit: true,
      rrule: '30 10 * * *',
      dtstart: LA_1030_EPOCH - 60 * 60_000,
      missedRunGraceMinutes: 30
    })
    const heldRun = store.createAutomationRun(recurring, LA_1030_EPOCH, 'scheduled')
    store.advanceAutomationNextRun(recurring.id, LA_1030_EPOCH + 5 * 60_000)

    const launch = vi.fn(async () => ({
      workspaceId: `r1::${workDir}`,
      terminalSessionId: 'tab-1'
    }))
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true }
    })

    service.start()
    try {
      await vi.waitFor(() => {
        expect(existsSync(catchUpFile)).toBe(true)
        expect(launch).toHaveBeenCalledTimes(1)
      })
      expect(readFileSync(catchUpFile, 'utf8')).toBe(`${heldRun.id}|1794335400000`)
    } finally {
      service.stop()
    }

    // 2. Transient retry on a --once --by bot wait: retried precheck keeps the original deadline slot.
    const home: FolderWorkspace = {
      id: 'f1',
      projectGroupId: 'g1',
      name: 'Bot',
      folderPath: workDir,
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
    vi.spyOn(store, 'getBots').mockReturnValue([
      makeTestBot({ id: 'bot-1', folderWorkspaceId: 'f1' })
    ])
    vi.spyOn(store, 'getFolderWorkspaces').mockReturnValue([home])

    const retryLog = join(workDir, 'retry.log')
    const deadlineAt = LA_1030_EPOCH + 10 * 60_000
    const onceWait = store.createAutomation({
      name: 'Retryable deadline wait',
      prompt: 'Check deadline',
      precheck: {
        command: `printf '%s|%s\\n' "$ORCA_AUTOMATION_RUN_ID" "$ORCA_AUTOMATION_SCHEDULED_FOR" >> "${retryLog}"`,
        timeoutSeconds: 10
      },
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: `r1::${workDir}`,
      timezone: 'UTC',
      timezoneExplicit: true,
      ...EVENT_ONLY_SCHEDULE,
      bot: {
        botId: 'bot-1',
        runsIn: 'chat',
        chat: { sessionId: 'bot-chat' },
        resultsTo: 'chat'
      },
      once: { by: deadlineAt }
    })

    let attempts = 0
    const botDispatcher = vi.fn(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new AutomationRetryableStartError('transient start failure')
      }
      return {
        sessionKind: 'chat' as const,
        chatSessionId: 'bot-chat',
        workspaceId: 'f1',
        terminalSessionId: null
      }
    })
    const retryService = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true },
      botDispatcher
    })

    vi.setSystemTime(deadlineAt + 1_000)
    retryService.start()
    try {
      await vi.waitFor(() => {
        expect(botDispatcher).toHaveBeenCalledTimes(1)
        const runs = store.listAutomationRuns(onceWait.id)
        expect(runs.some((entry) => entry.retryableStartFailure === true)).toBe(true)
      })

      // Advance past the 2-minute backoff for the first retry.
      await vi.advanceTimersByTimeAsync(3 * TICK_MS)
      await vi.waitFor(() => {
        expect(botDispatcher).toHaveBeenCalledTimes(2)
        const lines = readFileSync(retryLog, 'utf8').trim().split('\n')
        expect(lines).toHaveLength(2)
      })

      const lines = readFileSync(retryLog, 'utf8').trim().split('\n')
      const [secondRun, firstRun] = store.listAutomationRuns(onceWait.id)
      expect(lines[0]).toBe(`${firstRun.id}|${deadlineAt}`)
      expect(lines[1]).toBe(`${secondRun.id}|${deadlineAt}`)
    } finally {
      retryService.stop()
    }
  })
})
