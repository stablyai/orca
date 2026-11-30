import { afterEach, expect, it } from 'vitest'
import { HOST_TEST_NOW as NOW } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'
import {
  USAGE_LIMIT_STALL_MARGIN_MS,
  USAGE_LIMIT_STALL_STARTUP_DEFER_MS,
  USAGE_LIMIT_UNKNOWN_RESET_STALL_MS
} from './chat-worker-usage-limit-stall'
import {
  CHAT_WORKER_EXIT_SESSION as SESSION,
  createChatWorkerExitHarness
} from './chat-worker-exit-reporting.test-fixture'

const { startWorker, cleanup } = createChatWorkerExitHarness()
afterEach(cleanup)

it('escalates a usage limit once while Orca keeps continuing the worker, and again once it stops', async () => {
  const autoContinue = { enabled: true }
  const worker = await startWorker({ autoContinue })
  const resetsAt = new Date(NOW + 60_000).toISOString()
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toMatchObject([
    { failureKind: 'usageLimitReached', resetsAt, continuesAt: resetsAt, orcaContinues: true }
  ])

  // The continued turn meets the same limit while Orca still continues it: no second escalation.
  observeChatWorkerWorking(SESSION, worker.deps)
  await worker.finishAtUsageLimit('continued')
  expect(await worker.readReports()).toHaveLength(1)

  // Orca no longer continues it: the next limit escalates once more, with the reset.
  autoContinue.enabled = false
  observeChatWorkerWorking(SESSION, worker.deps)
  await worker.finishAtUsageLimit('stopped')
  const reports = await worker.readReports()
  expect(reports).toHaveLength(2)
  expect(reports[1]).toMatchObject({ failureKind: 'usageLimitReached', resetsAt })
  expect(reports[1]).not.toHaveProperty('orcaContinues')
})

// Invariant: a coordinator whose worker Orca promised to continue is woken again within a bounded
// time if the hold never lifts, exactly once per limit, across a restart too.
it('wakes the coordinator once when a usage-limit hold outlasts the continue Orca promised', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  // Orca's continue meets the limit again with a later reset: quiet, and the promise still stands.
  observeChatWorkerWorking(SESSION, worker.deps)
  const later = NOW + 3 * 60 * 60_000
  await worker.finishAtUsageLimit('continued', { resetsAt: later })
  expect(await worker.readReports()).toHaveLength(1)
  // Mail to the held worker waits behind its limit: it is no reason to stay quiet.
  worker.mailWorker('When you resume, also update the changelog.')
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  await worker.advanceTo(due - 1)
  expect(await worker.readReports()).toHaveLength(1)

  await worker.advanceTo(due)
  const reports = await worker.readReports()
  expect(reports).toHaveLength(2)
  // It names the later continue Orca now has scheduled, read from the turn it is held on now.
  expect(reports[1]).toMatchObject({
    failureKind: 'usageLimitReached',
    continuesAt: new Date(later).toISOString()
  })
  expect(reports[1]).toHaveProperty('stalledSince')
  expect(reports[1]).not.toHaveProperty('orcaContinues')

  // That later continue is the next promise, armed as the reminder went out: if it never comes
  // either, one last reminder, with Orca running throughout.
  await worker.advanceTo(later + USAGE_LIMIT_STALL_MARGIN_MS - 1)
  expect(await worker.readReports()).toHaveLength(2)
  await worker.advanceTo(later + USAGE_LIMIT_STALL_MARGIN_MS)
  const last = await worker.readReports()
  expect(last).toHaveLength(3)
  expect(last[2]).toMatchObject({ failureKind: 'usageLimitReached' })
  expect(last[2]).not.toHaveProperty('continuesAt')

  // A restart sends nothing more.
  worker.restart()
  await worker.advanceTo(later + 2 * 60 * 60_000)
  expect(await worker.readReports()).toHaveLength(3)
  // The mail sent during the hold is new work: meeting the limit on it is news, reminders or not.
  observeChatWorkerWorking(SESSION, worker.deps)
  await worker.finishAtUsageLimit('again')
  const after = await worker.readReports()
  expect(after).toHaveLength(4)
  expect(after[3]).toMatchObject({ failureKind: 'usageLimitReached' })
  expect(after[3]).not.toHaveProperty('stalledSince')
})

it('sends no stall wake when the worker resumes before the deadline, and keeps no timer for it', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  expect(worker.armedStalls()).toBe(1)
  observeChatWorkerWorking(SESSION, worker.deps)
  expect(worker.armedStalls()).toBe(0)
  await worker.advanceTo(NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS + 60 * 60_000)
  worker.restart()
  expect(await worker.readReports()).toHaveLength(1)
})

it('re-arms a stall deadline the restart found still pending, and wakes once when it passes', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  // The app went down before the deadline; the restarted app arms it from its records.
  worker.restart()
  await worker.advanceTo(NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing the reminder when storing it fails, and sends it once storage recovers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const insert = worker.database.insertMessage.bind(worker.database)
  let failures = 1
  worker.database.insertMessage = (message) => {
    if (failures > 0) {
      failures -= 1
      throw new Error('database or disk is full')
    }
    return insert(message)
  }
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  await worker.advanceTo(due)
  expect(await worker.readReports()).toHaveLength(1)
  await worker.advanceTo(due + 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing the reminder when reading its records fails as it comes due', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const read = worker.database.getMessageById.bind(worker.database)
  let failures = 1
  worker.database.getMessageById = (id) => {
    if (failures > 0) {
      failures -= 1
      throw new Error('database is locked')
    }
    return read(id)
  }
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  await worker.advanceTo(due)
  expect(await worker.readReports()).toHaveLength(1)
  await worker.advanceTo(due + 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing a reminder whose records could not be read when it was armed', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const read = worker.database.getMessageById.bind(worker.database)
  let failures = 1
  worker.database.getMessageById = (id) => {
    if (failures > 0) {
      failures -= 1
      throw new Error('database is locked')
    }
    return read(id)
  }
  worker.restart()
  await worker.advanceTo(NOW + 60 * 60_000)
  await worker.advanceTo(NOW + 60 * 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing reminders when a restart could not list the held workers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  worker.restart({ listed: false })
  await worker.advanceTo(NOW + 60 * 60_000)
  await worker.advanceTo(NOW + 60 * 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps one hourly probe for a reminder whose saves gave up, and delivers it once storage recovers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const insert = worker.database.insertMessage.bind(worker.database)
  let full = true
  worker.database.insertMessage = (message) => {
    if (full) {
      throw new Error('database or disk is full')
    }
    return insert(message)
  }
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  const minute = 60_000
  // The first try and six retries, backing off: then only the shared probe is left.
  for (const offset of [0, 1, 3, 7, 15, 31, 63]) {
    await worker.advanceTo(due + offset * minute)
  }
  expect(worker.armedStalls()).toBe(0)
  expect(worker.pendingTimers()).toBe(1)
  // A probe that fails again rejoins the set: still one timer, no new retry series.
  await worker.advanceTo(due + 123 * minute)
  await worker.advanceTo(due + 123 * minute)
  expect(worker.pendingTimers()).toBe(1)
  expect(await worker.readReports()).toHaveLength(1)
  full = false
  await worker.advanceTo(due + 183 * minute)
  await worker.advanceTo(due + 183 * minute)
  expect(await worker.readReports()).toHaveLength(2)
  expect(worker.pendingTimers()).toBe(0)
})

it('holds a deadline that passed while Orca was down until its continue sweep had its chance', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  worker.quit()
  const back = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS + 60 * 60_000
  await worker.advanceTo(back)
  worker.restart()
  // Orca still has this continue due: the reminder waits for the sweep, then a bounded while more.
  for (let at = back; at < back + USAGE_LIMIT_STALL_STARTUP_DEFER_MS; at += 30_000) {
    await worker.advanceTo(at)
  }
  expect(await worker.readReports()).toHaveLength(1)
  for (
    let at = back + USAGE_LIMIT_STALL_STARTUP_DEFER_MS;
    at <= back + 2 * USAGE_LIMIT_STALL_STARTUP_DEFER_MS;
    at += 30_000
  ) {
    await worker.advanceTo(at)
  }
  expect(await worker.readReports()).toHaveLength(2)
})

it('owes no stall wake for a usage limit with no reset time: its one escalation already says to act', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit('work', {})
  const [first] = await worker.readReports()
  expect(first).toMatchObject({ failureKind: 'usageLimitReached' })
  expect(first).not.toHaveProperty('orcaContinues')
  worker.restart()
  await worker.advanceTo(NOW + 2 * USAGE_LIMIT_UNKNOWN_RESET_STALL_MS)
  expect(await worker.readReports()).toHaveLength(1)
})
