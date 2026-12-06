import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { observeWorker } from './worker-presence-report'
import {
  QUIET_WAIT_NOTICE_AFTER_MS,
  QUIET_WAIT_REPORT_COVERS_MS,
  quietWaitDue,
  quietWaitNoticeId
} from './worker-quiet-wait-notice'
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

const GRACE_END = TURN_END + QUIET_WAIT_NOTICE_AFTER_MS
const LATEST = TURN_END + QUIET_WAIT_REPORT_COVERS_MS
const SILENT = 'It sent you no report on this task before that.'
const iso = (at: number) => new Date(at).toISOString()

describe('when a quiet-wait notice is due', () => {
  it('is 15 minutes after the turn end, or 30 after the last report, within 15 to 30', () => {
    expect(quietWaitDue(TURN_END, undefined)).toBe(GRACE_END)
    expect(quietWaitDue(TURN_END, TURN_END - 20 * MINUTE)).toBe(GRACE_END)
    expect(quietWaitDue(TURN_END, TURN_END - 10 * MINUTE)).toBe(TURN_END + 20 * MINUTE)
    expect(quietWaitDue(TURN_END, TURN_END)).toBe(LATEST)
    // A report stamped after the turn end, or in the future, never moves it past 30 minutes.
    expect(quietWaitDue(TURN_END, TURN_END + 5 * MINUTE)).toBe(LATEST)
    expect(quietWaitDue(TURN_END, TURN_END + 24 * 60 * MINUTE)).toBe(LATEST)
  })
})

describe('a terminal worker whose turn ends in a background wait', () => {
  let host: QuietWaitHost

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
  })

  afterEach(() => {
    host.close()
    vi.useRealTimers()
  })

  /** Through the hook ingress: the lead opens a turn, `during` runs inside it, then the turn ends in a wait. */
  function silentTurn(during: () => void = () => {}) {
    const orca = host.startOrca()
    host.post(orca, leadWorkingRow(TURN_START), { from: 'done', to: 'working' })
    during()
    vi.setSystemTime(TURN_END)
    host.post(orca, heldRow(TURN_END))
    return orca
  }

  /** This Dispatch's worker reports to its coordinator, stamped `at`. */
  function reportAt(at: number, type: 'status' | 'worker_done' = 'status'): void {
    vi.setSystemTime(at)
    host.workerSends(type, `Report at ${iso(at)}.`)
  }

  /** The notices sent by `at`, after any due before it ran. */
  function noticesBy(at: number): number {
    host.advanceTo(at)
    return host.quietNotices().length
  }

  it('wakes its coordinator once 15 minutes into a silent wait, with the command and its last words', () => {
    const orca = silentTurn()
    const rest = readWorkerPresence(host.db, host.dispatchId)
    expect(rest).toMatchObject({ presence: 'resting', fence: `background:${TURN_END}` })

    host.advanceTo(GRACE_END - 1)
    expect(host.quietNotices()).toEqual([])

    host.advanceTo(GRACE_END)
    const id = quietWaitNoticeId(host.dispatchId, TURN_END)
    expect(host.quietNotices()).toEqual([
      { id, type: 'escalation', body: expect.stringContaining('./rig/soak.sh 3') }
    ])
    const [notice] = host.quietNotices()
    expect(notice.body).toContain(`Worker ${HANDLE} ended its turn on task`)
    expect(notice.body).toContain(`at ${iso(TURN_END)} while its background task`)
    expect(notice.body).toContain(SILENT)
    expect(notice.body).toContain('Soak started; waiting for it.')
    expect(notice.body).not.toContain('still running')
    expect(host.notify).toHaveBeenCalledTimes(1)
    expect(host.notify).toHaveBeenCalledWith(`run:${host.runId}`, 'escalation', id)
    // The notice is its own message: the wait's rest and its report watermark are as they were.
    expect(readWorkerPresence(host.db, host.dispatchId)).toEqual(rest)

    // Re-posts of the same wait and hours more of it never repeat the notice.
    host.post(orca, heldRow(TURN_END))
    host.advanceTo(TURN_END + 180 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
    expect(host.notify).toHaveBeenCalledTimes(1)
  })

  it('waits 30 minutes for a turn that reported as it ended, then says when it last reported', () => {
    silentTurn(() => reportAt(TURN_END))
    expect(noticesBy(GRACE_END)).toBe(0)
    expect(noticesBy(LATEST - 1)).toBe(0)
    expect(noticesBy(LATEST)).toBe(1)
    const [notice] = host.quietNotices()
    expect(notice.body).toContain(`Its last report to you before that was at ${iso(TURN_END)}.`)
    expect(notice.body).not.toContain(SILENT)
    expect(noticesBy(TURN_END + 180 * MINUTE)).toBe(1)
  })

  it('counts a worker_done as a report, and sends nothing for a wait that ends before its due', () => {
    const orca = silentTurn(() => reportAt(TURN_END, 'worker_done'))
    expect(noticesBy(GRACE_END)).toBe(0)
    // The task ends 25 minutes in: the pane is idle on the same turn.
    vi.setSystemTime(TURN_END + 25 * MINUTE)
    host.post(
      orca,
      heldRow(TURN_END, { state: 'done', workingMode: undefined, backgroundCommands: undefined }),
      { from: 'working', to: 'done' }
    )
    expect(noticesBy(TURN_END + 120 * MINUTE)).toBe(0)
  })

  it('is due 30 minutes after a report, but never before 15 into the wait', () => {
    silentTurn(() => reportAt(TURN_END - 10 * MINUTE))
    expect(noticesBy(TURN_END + 20 * MINUTE - 1)).toBe(0)
    expect(noticesBy(TURN_END + 20 * MINUTE)).toBe(1)

    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    reportAt(TURN_END - 20 * MINUTE)
    silentTurn()
    expect(noticesBy(GRACE_END - 1)).toBe(0)
    expect(noticesBy(GRACE_END)).toBe(1)
  })

  it('counts a worker_done Orca rejected as the worker’s last report', () => {
    silentTurn(() => {
      host.db.insertMessage({
        from: HANDLE,
        to: 'term_elsewhere',
        subject: 'Done.',
        body: 'Done.',
        type: 'worker_done',
        payload: JSON.stringify({
          dispatchId: host.dispatchId,
          _orcaLifecycleRejection: { code: 'not_done', reason: 'checks still failing' }
        }),
        runId: host.runId
      })
      vi.setSystemTime(TURN_END)
      host.stampWrites()
    })
    expect(noticesBy(LATEST - 1)).toBe(0)
    expect(noticesBy(LATEST)).toBe(1)
  })

  it('does not count mail that never reached the coordinator', () => {
    silentTurn(() => {
      vi.setSystemTime(TURN_END)
      host.db.insertMessage({
        from: `dispatch:${host.dispatchId}`,
        to: 'term_peer',
        subject: 'Soak running.',
        body: 'Soak running.',
        type: 'status',
        runId: host.runId
      })
      host.stampWrites()
    })
    expect(noticesBy(GRACE_END)).toBe(1)
    expect(host.quietNotices()[0].body).toContain(SILENT)
  })

  it('notices a silent turn after earlier turns that reported, by 30 minutes', () => {
    // Turn A reported and finished; turn B reported and waited; turn C (this one) waits silently.
    reportAt(TURN_END - 40 * MINUTE)
    reportAt(TURN_END - 12 * MINUTE)
    silentTurn()
    expect(noticesBy(TURN_END + 18 * MINUTE - 1)).toBe(0)
    expect(noticesBy(TURN_END + 18 * MINUTE)).toBe(1)
    expect(host.quietNotices()[0].body).toContain(
      `Its last report to you before that was at ${iso(TURN_END - 12 * MINUTE)}.`
    )
    expect(noticesBy(TURN_END + 180 * MINUTE)).toBe(1)
  })

  it('notices a silent wait after an earlier turn replied in thread to the latest coordinator mail', () => {
    vi.setSystemTime(TURN_END - 40 * MINUTE)
    const asked = host.db.insertMessage({
      from: 'term_coordinator',
      to: `dispatch:${host.dispatchId}`,
      subject: 'Which rig?',
      body: 'Which rig?',
      type: 'status',
      runId: host.runId
    })
    host.stampWrites()
    vi.setSystemTime(TURN_END - 38 * MINUTE)
    host.db.insertMessage({
      from: `dispatch:${host.dispatchId}`,
      to: `run:${host.runId}`,
      subject: 'Rig 3.',
      body: 'Rig 3.',
      type: 'status',
      threadId: asked.id,
      runId: host.runId
    })
    host.stampWrites()
    silentTurn()
    expect(noticesBy(GRACE_END)).toBe(1)
  })

  it('ignores a report stamped after the turn end or in the future', () => {
    silentTurn()
    reportAt(TURN_END + 5 * MINUTE)
    host.workerSends('status', 'A clock running ahead.')
    host.db.db
      .prepare('UPDATE messages SET created_at = ? WHERE subject = ?')
      .run('2099-01-01 00:00:00', 'A clock running ahead.')
    expect(noticesBy(GRACE_END)).toBe(1)
    expect(host.quietNotices()[0].body).toContain(SILENT)
  })

  it('sends nothing for a wait a prompt or an exit replaced before its due', async () => {
    const orca = silentTurn()
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    host.post(
      orca,
      heldRow(TURN_END, {
        state: 'waiting',
        mainAgent: { state: 'waiting', stateStartedAt: TURN_END + 5 * MINUTE }
      }),
      { from: 'working', to: 'needs-you', transition: 'needs-input' }
    )
    await host.settle(TURN_END + 7 * MINUTE)
    expect(readWorkerPresence(host.db, host.dispatchId)?.presence).toBe('prompt')
    expect(noticesBy(TURN_END + 120 * MINUTE)).toBe(0)

    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    silentTurn()
    vi.setSystemTime(TURN_END + 5 * MINUTE)
    observeWorker(
      host.db,
      { kind: 'local', dispatch: host.db.getDispatchContextById(host.dispatchId)! },
      {
        presence: 'gone',
        fence: 'exit:1',
        legacyStopKey: 'exit:1',
        gone: { from: HANDLE, reason: 'exited', cause: 'exit code 137', lastOutput: 'Killed' }
      },
      host.deps()
    )
    host.stampWrites()
    expect(noticesBy(TURN_END + 120 * MINUTE)).toBe(0)
  })

  const closedDispatches: [string, (h: QuietWaitHost) => void][] = [
    ['completed (its worker_done was accepted)', (h) => h.db.completeDispatch(h.dispatchId)],
    [
      'is still starting',
      (h) =>
        h.db.db
          .prepare("INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'starting')")
          .run(h.dispatchId)
    ],
    [
      'is being stopped',
      (h) =>
        h.db.db
          .prepare("INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'stopping')")
          .run(h.dispatchId)
    ]
  ]

  it.each(closedDispatches)(
    'wakes nobody for a Dispatch that %s before the notice is due',
    (_name, after) => {
      silentTurn()
      after(host)
      host.advanceTo(TURN_END + 120 * MINUTE)
      expect(host.quietNotices()).toEqual([])
    }
  )

  it('wakes nobody once the lead takes another turn, and never uses a later turn’s words', () => {
    const orca = silentTurn()
    host.advanceTo(TURN_END + 5 * MINUTE)
    // A later transcript read of the same held turn is welcome.
    host.post(orca, heldRow(TURN_END, { lastAssistantMessage: 'Soak at 40%; still waiting.' }))
    host.advanceTo(GRACE_END)
    expect(host.quietNotices()[0]?.body).toContain('Soak at 40%; still waiting.')

    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    const next = silentTurn()
    host.advanceTo(TURN_END + 10 * MINUTE)
    // The task's notification woke the lead: the pane stays working, so only its row says so.
    host.post(
      next,
      leadWorkingRow(TURN_END + 10 * MINUTE, { turnStartedAt: TURN_END + 10 * MINUTE })
    )
    expect(readWorkerPresence(host.db, host.dispatchId)?.presence).toBe('working')
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toEqual([])
  })

  it('re-arms a timer that fires early, and retries a send that did not store', () => {
    silentTurn()
    // A host timer that fires before the grace (the wall clock moved back) waits out the rest.
    const timer = host.timers.find((t) => !t.cancelled)!
    vi.setSystemTime(TURN_END + 10 * MINUTE)
    host.timers = host.timers.filter((t) => t !== timer)
    timer.run()
    expect(host.quietNotices()).toEqual([])
    expect(host.timers.filter((t) => !t.cancelled).map((t) => t.at)).toEqual([GRACE_END])

    // The first send rolls back; the retry a minute later stores exactly one notice.
    const insert = vi.spyOn(host.db, 'insertMessage').mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY')
    })
    host.advanceTo(GRACE_END)
    expect(host.quietNotices()).toEqual([])
    expect(host.notify).not.toHaveBeenCalled()
    insert.mockRestore()
    host.advanceTo(GRACE_END + MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
    expect(host.notify).toHaveBeenCalledTimes(1)
    host.advanceTo(GRACE_END + 10 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('keeps one notice when waking the coordinator throws after the notice committed', () => {
    host.notify.mockImplementation(() => {
      throw new Error('coordinator pane gone')
    })
    silentTurn()
    host.advanceTo(GRACE_END)
    host.advanceTo(GRACE_END + 10 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
    expect(host.notify).toHaveBeenCalledTimes(1)
  })

  it('re-arms across a restart, before or after the grace, and still sends one notice', async () => {
    silentTurn()
    host.advanceTo(TURN_END + 5 * MINUTE)
    await host.restart({ [PANE]: heldRow(TURN_END) })
    host.advanceTo(GRACE_END - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(GRACE_END)
    expect(host.quietNotices()).toHaveLength(1)

    // A second restart, past the grace, finds the notice already sent.
    host.advanceTo(GRACE_END + 30 * MINUTE)
    await host.restart({ [PANE]: heldRow(TURN_END) }, 'incarnation_3')
    host.advanceTo(GRACE_END + 31 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)

    // A restart that first finds the wait past its grace decides it once its startup settles.
    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    silentTurn()
    host.timers.forEach((t) => (t.cancelled = true))
    const restartedAt = GRACE_END + 20 * MINUTE
    vi.setSystemTime(restartedAt)
    await host.restart({ [PANE]: heldRow(TURN_END) })
    host.advanceTo(restartedAt + 30_000 - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(restartedAt + 30_000)
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('keeps a deferred notice’s due across two restarts', async () => {
    silentTurn(() => reportAt(TURN_END))
    host.advanceTo(TURN_END + 20 * MINUTE)
    await host.restart({ [PANE]: heldRow(TURN_END) })
    host.advanceTo(TURN_END + 25 * MINUTE)
    await host.restart({ [PANE]: heldRow(TURN_END) }, 'incarnation_3')
    expect(noticesBy(LATEST - 1)).toBe(0)
    expect(noticesBy(LATEST)).toBe(1)
    expect(noticesBy(TURN_END + 120 * MINUTE)).toBe(1)
  })

  it('relays one notice for a paired server’s worker to its Run home', async () => {
    host.db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (
           dispatch_id, home_run_id, task_id, home_peer_fingerprint, runtime_epoch,
           pane_key, process_incarnation, state, depth
         ) VALUES ('ctx_remote', 'run_home', 'task_home', 'peer', 'epoch', ?, 'incarnation_1', 'ready', 1)`
      )
      .run(PANE)
    // The pane runs the paired worker: no local Dispatch claims it.
    host.db.completeDispatch(host.dispatchId)
    silentTurn()
    host.advanceTo(GRACE_END)
    await host.restart({ [PANE]: heldRow(TURN_END) }, 'incarnation_1')
    host.advanceTo(GRACE_END + 10 * MINUTE)
    const relayed = host.db.db
      .prepare(
        "SELECT message_id, payload FROM federation_relay_items WHERE dispatch_id = 'ctx_remote'"
      )
      .all()
    expect(relayed).toEqual([
      {
        message_id: quietWaitNoticeId('ctx_remote', TURN_END),
        payload: expect.stringContaining('went quiet waiting on its background task')
      }
    ])
    expect(host.quietNotices()).toEqual([])
  })
})
