import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as statusIndexLockWait from '../../git/source-control/status/status-index-lock-wait'
import type { AutomationCreateInput } from '#shared/automations/automation-definition'
import { scheduledStartRetryDue } from '#shared/automations/scheduling/automation-start-retry'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { AutomationService } from '../automation-service'

const waitHook = vi.hoisted((): { current?: () => Promise<void> } => ({}))

vi.mock('../../git/source-control/status/status-index-lock-wait', async (importOriginal) => {
  const actual = await importOriginal<typeof statusIndexLockWait>()
  return {
    ...actual,
    waitForIndexLockRelease: (...args: Parameters<typeof actual.waitForIndexLockRelease>) =>
      waitHook.current ? waitHook.current() : actual.waitForIndexLockRelease(...args)
  }
})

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

let root = ''
let repoPath = ''
let linkedWorktreePath = ''
let plainFolderPath = ''
let nestedFolderPath = ''

const SCHEDULE = {
  timezone: 'UTC',
  rrule: '*/30 * * * *',
  dtstart: Date.parse('2026-11-01T00:00:00Z')
}

async function waitForSettledRun(
  store: Awaited<ReturnType<typeof createStore>>,
  run: { id: string; automationId: string }
) {
  return vi.waitFor(
    () => {
      const row = store.listAutomationRuns(run.automationId).find((entry) => entry.id === run.id)
      expect(row).toBeDefined()
      expect(row?.status).not.toBe('pending')
      expect(row?.status).not.toBe('dispatching')
      return row
    },
    { timeout: 15_000 }
  )
}

function initGitRepoWithWorktree(): void {
  repoPath = join(root, 'repo')
  linkedWorktreePath = join(root, 'linked-wt')
  plainFolderPath = join(root, 'plain-folder')
  nestedFolderPath = join(repoPath, 'app')
  mkdirSync(nestedFolderPath, { recursive: true })
  mkdirSync(plainFolderPath, { recursive: true })
  execFileSync('git', ['init', '--quiet'], { cwd: repoPath })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoPath })
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoPath })
  writeFileSync(join(repoPath, 'README.md'), 'init\n')
  execFileSync('git', ['add', 'README.md'], { cwd: repoPath })
  execFileSync('git', ['commit', '--quiet', '-m', 'init'], { cwd: repoPath })
  execFileSync('git', ['worktree', 'add', '--quiet', '-b', 'wt-branch', linkedWorktreePath], {
    cwd: repoPath
  })
}

type ScheduleOverrides = Partial<
  Pick<AutomationCreateInput, 'missedRunGraceMinutes' | 'precheck' | 'rrule'>
>

async function mainRepoAutomation(schedule: ScheduleOverrides = {}) {
  const store = await createStore()
  store.addRepo({
    id: 'r1',
    path: repoPath,
    displayName: 'repo',
    badgeColor: '#fff',
    addedAt: 1
  })
  const auto = store.createAutomation({
    name: 'Main repo',
    prompt: 'Check',
    agentId: 'claude',
    projectId: 'r1',
    workspaceMode: 'existing',
    workspaceId: `r1::${repoPath}`,
    ...SCHEDULE,
    ...schedule
  })
  const launch = vi.fn(async (req: { automation: { workspaceId: string | null } }) => ({
    workspaceId: req.automation.workspaceId ?? `r1::${repoPath}`,
    terminalSessionId: 'tab-1'
  }))
  const service = new AutomationService(store, {
    terminalLauncher: { launch, available: () => true }
  })
  return { store, auto, launch, service }
}

async function scheduledRunAtLockedSlot(schedule: ScheduleOverrides = {}) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
  vi.setSystemTime(new Date('2026-12-09T00:00:00Z'))
  const { store, auto, launch, service } = await mainRepoAutomation({
    rrule: '0 9 * * *',
    ...schedule
  })
  const slot = auto.nextRunAt
  vi.setSystemTime(slot + store.parts.automations.getAutomationScheduleSpreadMs(auto, slot))
  const mainLock = join(repoPath, '.git', 'index.lock')
  writeFileSync(mainLock, '')
  waitHook.current = () => Promise.resolve()
  service.start()
  await vi.waitFor(() => expect(store.listAutomationRuns(auto.id)).toHaveLength(1), {
    timeout: 15_000
  })
  return { store, auto, launch, service, slot, mainLock }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-existing-ws-lock-'))
  testState.dir = join(root, 'userData')
  mkdirSync(testState.dir, { recursive: true })
  initGitRepoWithWorktree()
})

afterEach(async () => {
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

describe('existing-mode persistent git index.lock guard (#18690)', () => {
  it('skips persistent index.lock in a main checkout, a folder inside it and a linked worktree without deleting it, dispatches after removal, and allows non-git folders', async () => {
    const store = await createStore()
    store.addRepo({
      id: 'r1',
      path: repoPath,
      displayName: 'repo',
      badgeColor: '#fff',
      addedAt: 1
    })
    store.addRepo({
      id: 'r-folder',
      path: plainFolderPath,
      displayName: 'folder',
      badgeColor: '#fff',
      addedAt: 1,
      kind: 'folder'
    })
    store.addRepo({
      id: 'r-nested',
      path: nestedFolderPath,
      displayName: 'nested',
      badgeColor: '#fff',
      addedAt: 1,
      kind: 'folder'
    })
    const nestedAuto = store.createAutomation({
      name: 'Folder inside the checkout',
      prompt: 'Check',
      agentId: 'claude',
      projectId: 'r-nested',
      workspaceMode: 'existing',
      workspaceId: `r-nested::${nestedFolderPath}`,
      ...SCHEDULE
    })
    const mainAuto = store.createAutomation({
      name: 'Main repo',
      prompt: 'Check',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: `r1::${repoPath}`,
      ...SCHEDULE
    })
    const wtAuto = store.createAutomation({
      name: 'Linked worktree',
      prompt: 'Check',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: `r1::${linkedWorktreePath}`,
      ...SCHEDULE
    })
    const folderAuto = store.createAutomation({
      name: 'Folder',
      prompt: 'Check',
      agentId: 'claude',
      projectId: 'r-folder',
      workspaceMode: 'existing',
      workspaceId: `r-folder::${plainFolderPath}`,
      ...SCHEDULE
    })
    const launch = vi.fn(async (req: { automation: { workspaceId: string | null } }) => ({
      workspaceId: req.automation.workspaceId ?? `r1::${repoPath}`,
      terminalSessionId: 'tab-1'
    }))
    const service = new AutomationService(store, {
      terminalLauncher: { launch, available: () => true }
    })

    const mainLock = join(repoPath, '.git', 'index.lock')
    writeFileSync(mainLock, '')
    const mainRefused = await waitForSettledRun(store, await service.runNow(mainAuto.id))
    expect(mainRefused?.status).toBe('skipped_unavailable')
    expect(mainRefused?.errorCode).toBe('gitIndexLocked')
    expect((await waitForSettledRun(store, await service.runNow(nestedAuto.id)))?.errorCode).toBe(
      'gitIndexLocked'
    )
    expect(existsSync(mainLock)).toBe(true)
    rmSync(mainLock)
    expect((await waitForSettledRun(store, await service.runNow(mainAuto.id)))?.status).toBe(
      'dispatched'
    )

    const linkedGitDir = execFileSync('git', ['rev-parse', '--git-dir'], {
      cwd: linkedWorktreePath,
      encoding: 'utf-8'
    }).trim()
    const linkedLock = join(linkedGitDir, 'index.lock')
    writeFileSync(linkedLock, '')
    const wtRefused = await waitForSettledRun(store, await service.runNow(wtAuto.id))
    expect(wtRefused?.status).toBe('skipped_unavailable')
    expect(wtRefused?.errorCode).toBe('gitIndexLocked')
    expect(existsSync(linkedLock)).toBe(true)
    rmSync(linkedLock)
    expect((await waitForSettledRun(store, await service.runNow(wtAuto.id)))?.status).toBe(
      'dispatched'
    )

    expect((await waitForSettledRun(store, await service.runNow(folderAuto.id)))?.status).toBe(
      'dispatched'
    )
    expect(launch).toHaveBeenCalledTimes(3)
  })

  it('dispatches past a lock a killed Git left behind', async () => {
    const { store, auto, service } = await mainRepoAutomation()
    const mainLock = join(repoPath, '.git', 'index.lock')
    writeFileSync(mainLock, '')
    const anHourAgo = new Date(Date.now() - 60 * 60_000)
    utimesSync(mainLock, anHourAgo, anHourAgo)
    const settled = await waitForSettledRun(store, await service.runNow(auto.id))
    expect(settled?.status).toBe('dispatched')
    expect(existsSync(mainLock)).toBe(true)
  })

  it('refuses the changed automation instead of recording gitIndexLocked when the automation changes during the lock wait', async () => {
    const { store, auto, launch, service } = await mainRepoAutomation()

    const mainLock = join(repoPath, '.git', 'index.lock')
    writeFileSync(mainLock, '')
    let waitCalls = 0
    waitHook.current = async () => {
      waitCalls += 1
      store.updateAutomation(auto.id, { enabled: false })
    }
    try {
      const settled = await waitForSettledRun(store, await service.runNow(auto.id))
      expect(waitCalls).toBe(1)
      expect(settled?.status).toBe('skipped_unavailable')
      expect(settled?.errorCode).toBe('automationChanged')
      expect(existsSync(mainLock)).toBe(true)
      expect(launch).not.toHaveBeenCalled()
    } finally {
      waitHook.current = undefined
    }
  })

  it('starts a scheduled run on its retry after a commit held the lock', async () => {
    const { store, auto, launch, service, slot, mainLock } = await scheduledRunAtLockedSlot({
      precheck: { command: 'mkdir passes-once', timeoutSeconds: 300 }
    })
    try {
      const refused = await waitForSettledRun(store, store.listAutomationRuns(auto.id)[0]!)
      expect(refused?.status).toBe('skipped_unavailable')
      expect(refused?.errorCode).toBe('gitIndexLocked')
      expect(existsSync(join(repoPath, 'passes-once'))).toBe(false)
      const retryAt = Math.max(refused!.createdAt, refused!.startedAt!) + 2 * 60_000
      expect(scheduledStartRetryDue([refused!], retryAt - 1)).toBeNull()
      expect(scheduledStartRetryDue([refused!], retryAt)).toBe(slot)

      rmSync(mainLock)
      await vi.advanceTimersByTimeAsync(3 * 60_000)
      await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1), { timeout: 15_000 })
      const retried = await waitForSettledRun(store, store.listAutomationRuns(auto.id)[0]!)
      expect(retried).toMatchObject({ status: 'dispatched', scheduledFor: slot })
    } finally {
      waitHook.current = undefined
      service.stop()
      vi.useRealTimers()
    }
  })

  it.each<[string, ScheduleOverrides]>([
    ['its grace leaves no time for a retry', { missedRunGraceMinutes: 0 }],
    ['the next occurrence comes before a retry', { rrule: '*/2 * * * *' }]
  ])('launches a scheduled run into the lock when %s', async (_reason, schedule) => {
    const { store, auto, launch, service, slot } = await scheduledRunAtLockedSlot(schedule)
    try {
      await waitForSettledRun(store, store.listAutomationRuns(auto.id)[0]!)
      expect(launch).toHaveBeenCalledTimes(1)
      expect(store.listAutomationRuns(auto.id)).toMatchObject([
        { status: 'dispatched', scheduledFor: slot }
      ])
    } finally {
      waitHook.current = undefined
      service.stop()
      vi.useRealTimers()
    }
  })
})
