import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as LastReport from '../../db/messages/last-coordinator-report'
import { QUIET_WAIT_NOTICE_AFTER_MS, QUIET_WAIT_REPORT_COVERS_MS } from './worker-quiet-wait-notice'
import {
  HANDLE,
  MINUTE,
  PANE,
  QuietWaitHost,
  TURN_END,
  TURN_START,
  heldRow,
  leadWorkingRow
} from './worker-quiet-wait.test-fixture'

// The last-report read, with failures and calls this test controls; it reads for real otherwise.
const reads = vi.hoisted(() => ({ failNext: 0, calls: 0 }))
vi.mock('../../db/messages/last-coordinator-report', async (importOriginal) => {
  const real = await importOriginal<typeof LastReport>()
  return {
    ...real,
    lastCoordinatorReportAt: (...args: Parameters<typeof real.lastCoordinatorReportAt>) => {
      reads.calls += 1
      if (reads.failNext > 0) {
        reads.failNext -= 1
        throw new Error('SQLITE_BUSY')
      }
      return real.lastCoordinatorReportAt(...args)
    }
  }
})

const GRACE_END = TURN_END + QUIET_WAIT_NOTICE_AFTER_MS
const LATEST = TURN_END + QUIET_WAIT_REPORT_COVERS_MS
const UNKNOWN = 'Orca could not read when it last reported to you.'

describe('a quiet-wait notice whose last-report read fails or is not needed', () => {
  let host: QuietWaitHost

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TURN_START)
    reads.failNext = 0
    reads.calls = 0
    host = new QuietWaitHost()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    host.close()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function waitAfter(report: boolean): void {
    const orca = host.startOrca()
    host.post(orca, leadWorkingRow(TURN_START), { from: 'done', to: 'working' })
    vi.setSystemTime(TURN_END)
    if (report) {
      host.workerSends('status', 'Soak running; I will report when it ends.')
    }
    host.post(orca, heldRow(TURN_END))
  }

  /** Runs every timer due by `at`, minute by minute, as a host's timers would. */
  function runTo(at: number): void {
    for (let now = Date.now(); now < at; now = Math.min(now + MINUTE, at)) {
      host.advanceTo(Math.min(now + MINUTE, at))
    }
  }

  it('recovers from failed reads and keeps the due a report sets', () => {
    waitAfter(true)
    reads.failNext = 2
    runTo(LATEST - 1)
    expect(host.quietNotices()).toEqual([])
    expect(reads.failNext).toBe(0)
    runTo(LATEST)
    const notices = host.quietNotices()
    expect(notices).toHaveLength(1)
    expect(notices[0].body).toContain(
      `Its last report to you before that was at ${new Date(TURN_END).toISOString()}.`
    )
  })

  it('sends at the latest due, saying the report time is unknown, when every read fails', () => {
    waitAfter(false)
    reads.failNext = Number.POSITIVE_INFINITY
    runTo(LATEST - 1)
    expect(host.quietNotices()).toEqual([])
    runTo(LATEST)
    const notices = host.quietNotices()
    expect(notices).toHaveLength(1)
    expect(notices[0].body).toContain(UNKNOWN)
    expect(notices[0].body).not.toContain('It sent you no report')
    runTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('checks the holds before it reads the worker’s mail', () => {
    waitAfter(false)
    const helper = host.db.createDispatchContext({
      taskId: host.db.createTask({ spec: 'helper', runId: host.runId }).id,
      assigneeHandle: 'term_helper',
      creator: { kind: 'terminal', handle: HANDLE, paneKey: PANE },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
    runTo(TURN_END + 60 * MINUTE)
    expect(host.quietNotices()).toEqual([])
    expect(reads.calls).toBe(0)
    host.db.completeDispatch(helper)
    runTo(TURN_END + 66 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
    expect(reads.calls).toBe(1)
  })

  const liveTimers = () => host.timers.filter((t) => !t.cancelled)

  it('holds the notice while the pane resolves to nobody, and decides it at the latest due', () => {
    waitAfter(false)
    host.handleUnresolved = true
    runTo(GRACE_END + 5 * MINUTE)
    expect(host.quietNotices()).toEqual([])
    host.handleUnresolved = false
    runTo(GRACE_END + 10 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)

    // Unresolved through the latest due: decided then, once.
    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    waitAfter(false)
    host.handleUnresolved = true
    runTo(LATEST - 1)
    expect(host.quietNotices()).toEqual([])
    runTo(LATEST)
    expect(host.quietNotices()).toHaveLength(1)
    runTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
    expect(liveTimers()).toEqual([])
  })

  it('drops an unresolved pane’s notice and its timer once the Dispatch closes', () => {
    waitAfter(false)
    host.handleUnresolved = true
    runTo(GRACE_END)
    expect(liveTimers()).toHaveLength(1)
    host.db.completeDispatch(host.dispatchId)
    runTo(GRACE_END + 5 * MINUTE)
    expect(liveTimers()).toEqual([])
    runTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toEqual([])
  })

  it('sends at the latest due a notice whose hold clears before it, after a restart', async () => {
    waitAfter(true)
    host.waitingForMail = true
    // A restart 17 minutes in sets the 5-minute rechecks off the 30-minute mark.
    vi.setSystemTime(TURN_END + 17 * MINUTE)
    await host.restart({ [PANE]: heldRow(TURN_END) })
    runTo(TURN_END + 28 * MINUTE)
    host.waitingForMail = false
    runTo(LATEST - 1)
    expect(host.quietNotices()).toEqual([])
    runTo(LATEST)
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('sends nothing for a terminal worker offered for a restart, though its pane is unresolved', () => {
    waitAfter(false)
    host.handleUnresolved = true
    host.db.db
      .prepare(
        "INSERT INTO worker_dispatches (dispatch_id, state, stage) VALUES (?, 'ready', 'restart_offered')"
      )
      .run(host.dispatchId)
    runTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toEqual([])
    expect(liveTimers()).toEqual([])
  })
})
