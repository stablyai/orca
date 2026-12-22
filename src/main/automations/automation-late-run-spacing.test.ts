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

function addDaily(store: Store, daily: { name: string; time: string; graceMinutes?: number }) {
  const [hour, minute] = daily.time.split(':').map(Number)
  return store.createAutomation({
    name: daily.name,
    prompt: 'Work',
    agentId: 'claude',
    projectId: 'r1',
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
    ['05:00', 'skipped_missed']
  ])
  service.stop()
})

it('spaces unclaimed rows and missed runs after a restart, and another restart keeps every turn', async () => {
  vi.setSystemTime(at('04:00'))
  const store = storeWithRepo()
  // Orca stopped before it claimed these two rows. The digest's grace ends at 09:10.
  for (const daily of [
    { name: 'report', time: '05:00' },
    { name: 'digest', time: '05:30', graceMinutes: 220 }
  ]) {
    const automation = addDaily(store, daily)
    store.createAutomationRun(automation, at(daily.time), 'scheduled')
    store.advanceAutomationNextRun(automation.id, at(daily.time))
  }
  addDaily(store, { name: 'backup', time: '06:00' })
  // Its grace ends at 09:10 too.
  addDaily(store, { name: 'audit', time: '07:00', graceMinutes: 130 })
  await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })

  const launched: string[] = []
  vi.setSystemTime(at('09:00'))
  const first = startService(store, launched)
  await awakeUntil('09:15')
  expect(launched).toEqual(['report at 09:00'])
  first.stop()
  await closeTestStores()

  const reopened = createStore()
  const second = startService(reopened, launched)
  await awakeUntil('13:00')
  expect(launched).toEqual([
    'report at 09:00',
    'digest at 09:30',
    'backup at 10:00',
    'audit at 11:00'
  ])
  expect(reopened.listAutomationRuns().map((run) => run.status)).toEqual([
    'dispatched',
    'dispatched',
    'dispatched',
    'dispatched'
  ])
  second.stop()
})
