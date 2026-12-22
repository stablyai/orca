import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Store } from '../persistence/loading-store/store'
import { AutomationService } from './automation-service'
import type { AutomationLauncher } from './launch/automation-launch'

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

const TICK_MS = 60_000

// Why: offset-less times are local, matching the schedules' local BYHOUR in any CI TZ.
const at = (time: string): number => new Date(`2026-11-09T${time}:00`).getTime()
const clockTime = (ms: number): string => new Date(ms).toTimeString().slice(0, 5)

beforeEach(async () => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-automations-late-runs-test-'))
  // Loaded lazily by the first launch, outside fake time.
  await import('./dispatch/automation-dispatch-request')
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval'] })
})

afterEach(async () => {
  await closeTestStores()
  vi.useRealTimers()
  rmSync(testState.dir, { recursive: true, force: true })
})

function storeWithRepo(): Store {
  const store = createStore()
  store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  return store
}

function addDaily(
  store: Store,
  daily: { name: string; time: string; graceMinutes?: number; projectId?: string }
) {
  const [hour, minute] = daily.time.split(':').map(Number)
  return store.createAutomation({
    name: daily.name,
    prompt: 'Work',
    agentId: 'claude',
    projectId: daily.projectId ?? 'r1',
    workspaceMode: 'existing',
    workspaceId: 'r1::wt1',
    timezone: 'UTC',
    rrule: `FREQ=DAILY;BYHOUR=${hour};BYMINUTE=${minute}`,
    dtstart: new Date('2026-11-08T00:00:00').getTime(),
    missedRunGraceMinutes: daily.graceMinutes ?? 720
  })
}

function startService(store: Store, launched: string[]): AutomationService {
  const launch: AutomationLauncher = async ({ automation }) => {
    if (automation.name === 'broken') {
      throw new Error('No terminal opened')
    }
    launched.push(`${automation.name} at ${clockTime(Date.now())}`)
    return { workspaceId: 'r1::wt1', terminalSessionId: 'tab-1' }
  }
  const service = new AutomationService(store, {
    terminalLauncher: { launch, available: () => true },
    terminalObserver: {
      resolveRunTerminal: (run) => run.id,
      observeCompletion: () => new Promise(() => {})
    }
  })
  service.start()
  return service
}

async function awakeUntil(time: string): Promise<void> {
  while (Date.now() < at(time)) {
    await vi.advanceTimersByTimeAsync(TICK_MS)
  }
}

// The names sort against the slots, so list order alone never passes.
it('starts runs missed during sleep as far apart as their slots, across a second sleep', async () => {
  vi.setSystemTime(at('04:00'))
  const store = storeWithRepo()
  addDaily(store, { name: 'too late', time: '05:00', graceMinutes: 60 })
  addDaily(store, { name: 'site deploy', time: '06:00' })
  addDaily(store, { name: 'shop deploy', time: '06:00' })
  addDaily(store, { name: 'docs', time: '06:20' })
  // Its grace ends at 09:30, while it waits.
  addDaily(store, { name: 'backup', time: '07:00', graceMinutes: 150 })
  // Its turn is 11:00, but 90 minutes of grace don't cover the sleep after that.
  addDaily(store, { name: 'slept past', time: '08:00', graceMinutes: 90 })
  addDaily(store, { name: 'audit', time: '08:30' })
  addDaily(store, { name: 'on time', time: '09:30' })
  // Its turn is 13:00. No agent opens, so the digest keeps its gap to the audit instead.
  addDaily(store, { name: 'broken', time: '10:15' })
  addDaily(store, { name: 'digest', time: '10:30' })
  const launched: string[] = []
  const service = startService(store, launched)

  vi.setSystemTime(at('08:59'))
  await awakeUntil('10:05')
  expect(launched.filter((start) => !start.startsWith('on time'))).toEqual([
    'shop deploy at 09:00',
    'site deploy at 09:00',
    'docs at 09:20',
    'backup at 10:00'
  ])
  // Its spread and one tick at most: it never waits for late ones.
  expect(launched.find((start) => start.startsWith('on time'))).toMatch(/ at 09:3[0-4]$/)

  // The audit's turn (11:00) and the last two slots pass in the second sleep.
  launched.length = 0
  vi.setSystemTime(at('11:59'))
  await awakeUntil('15:00')
  expect(launched).toEqual(['audit at 12:00', 'digest at 13:01'])
  expect(
    store
      .listAutomationRuns()
      .filter((run) => run.status !== 'dispatched')
      .map((run) => [clockTime(run.scheduledFor), run.status])
  ).toEqual([
    ['10:15', 'dispatch_failed'],
    ['08:00', 'skipped_missed'],
    ['05:00', 'skipped_missed']
  ])
  service.stop()
})

it('continues the line after a restart, oldest first, and counts a long shutdown against grace', async () => {
  vi.setSystemTime(at('04:00'))
  let store = storeWithRepo()
  // Orca stopped before it claimed these two rows. The digest's grace ends at 09:10.
  for (const daily of [
    { name: 'report', time: '05:00' },
    { name: 'digest', time: '05:30', graceMinutes: 220 }
  ]) {
    const automation = addDaily(store, daily)
    store.createAutomationRun(automation, at(daily.time), 'scheduled')
    store.advanceAutomationNextRun(automation.id, at(daily.time))
  }
  // Its host's own server took it over: it stays due here, never starts and must not hold the others.
  store.addSshTarget({
    id: 'ssh-1',
    label: 'moved',
    host: 'moved.test',
    port: 22,
    username: 'orca'
  })
  store.addRepo({
    id: 'r2',
    path: '/moved',
    displayName: 'moved',
    badgeColor: '#fff',
    addedAt: 1,
    connectionId: 'ssh-1'
  })
  addDaily(store, { name: 'moved', time: '04:30', projectId: 'r2' })
  store.updateSshTarget('ssh-1', { orcadFence: { environmentId: 'env-1' } })
  addDaily(store, { name: 'backup', time: '04:40' })
  // Its grace ends at 09:10 too, and its turn is 10:50.
  addDaily(store, { name: 'audit', time: '07:00', graceMinutes: 130 })
  addDaily(store, { name: 'docs', time: '08:00' })
  await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })

  const launched: string[] = []
  for (const [opened, closed] of [
    ['09:00', '09:15'],
    ['09:15', '09:25'],
    ['09:25', '09:55'],
    ['13:00', '13:10']
  ]) {
    vi.setSystemTime(at(opened))
    const service = startService(store, launched)
    await awakeUntil(closed)
    service.stop()
    await closeTestStores()
    store = createStore()
  }
  expect(launched).toEqual([
    'backup at 09:00',
    'report at 09:20',
    'digest at 09:50',
    'docs at 13:00'
  ])
  expect(
    store
      .listAutomationRuns()
      .filter((run) => run.status !== 'dispatched')
      .map((run) => [clockTime(run.scheduledFor), run.status])
  ).toEqual([['07:00', 'skipped_missed']])
})
