import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUIET_WAIT_NOTICE_AFTER_MS, quietWaitNoticeId } from './worker-quiet-wait-notice'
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
const RECHECK = 5 * MINUTE
const TOKEN = `ghp_${'a1B2'.repeat(9)}`
const CAPABILITY = `dcap_${'s'.repeat(24)}`

describe('the custody of a quiet-wait notice', () => {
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

  function silentTurn(held = heldRow(TURN_END)) {
    const orca = host.startOrca()
    host.post(orca, leadWorkingRow(TURN_START), { from: 'done', to: 'working' })
    vi.setSystemTime(TURN_END)
    host.post(orca, held)
    return orca
  }

  const holds: [string, (h: QuietWaitHost) => () => void][] = [
    [
      'a check --wait',
      (h) => {
        h.waitingForMail = true
        return () => (h.waitingForMail = false)
      }
    ],
    [
      'an open helper',
      (h) => {
        const helper = h.db.createDispatchContext({
          taskId: h.db.createTask({ spec: 'helper', runId: h.runId }).id,
          assigneeHandle: 'term_helper',
          creator: { kind: 'terminal', handle: HANDLE, paneKey: PANE },
          maxDepth: Number.MAX_SAFE_INTEGER
        }).id
        return () => h.db.completeDispatch(helper)
      }
    ],
    [
      'a question waiting on its answer',
      (h) => {
        h.db.createQuestion({
          runId: h.runId,
          dispatchId: h.dispatchId,
          askerHandle: HANDLE,
          question: 'Keep the soak running?'
        })
        h.stampWrites()
        return () => void h.db.closeQuestionsForDispatch(h.dispatchId)
      }
    ],
    [
      'a start not yet accepted',
      (h) => {
        h.db.db
          .prepare("INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'starting')")
          .run(h.dispatchId)
        return () =>
          h.db.db
            .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
            .run(h.dispatchId)
      }
    ]
  ]

  it.each(holds)('holds the notice while %s lasts, then sends it once', (_name, hold) => {
    silentTurn()
    const release = hold(host)
    host.advanceTo(TURN_END + 60 * MINUTE)
    expect(host.quietNotices()).toEqual([])
    release()
    host.advanceTo(TURN_END + 60 * MINUTE + RECHECK)
    host.advanceTo(TURN_END + 180 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
    expect(host.notify).toHaveBeenCalledTimes(1)
  })

  it('holds a reported turn’s notice past its due, then sends it once the hold clears', () => {
    const orca = host.startOrca()
    host.post(orca, leadWorkingRow(TURN_START), { from: 'done', to: 'working' })
    vi.setSystemTime(TURN_END)
    host.workerSends('status', 'Soak running; I will report when it ends.')
    host.post(orca, heldRow(TURN_END))
    host.waitingForMail = true
    host.advanceTo(TURN_END + 60 * MINUTE)
    expect(host.quietNotices()).toEqual([])
    host.waitingForMail = false
    host.advanceTo(TURN_END + 60 * MINUTE + RECHECK)
    host.advanceTo(TURN_END + 180 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('sends nothing for an old row once the pane runs another Dispatch', () => {
    silentTurn()
    host.advanceTo(TURN_END + 5 * MINUTE)
    // The Dispatch closes and the same terminal takes a new one; the old wait's row still shows.
    host.db.completeDispatch(host.dispatchId)
    const next = host.db.createDispatchContext({
      taskId: host.db.createTask({ spec: 'next task', runId: host.runId }).id,
      assigneeHandle: HANDLE,
      assigneePaneKey: PANE,
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
    expect(host.db.getActiveDispatchForTerminal(HANDLE, PANE)?.id).toBe(next)
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toEqual([])
    expect(host.db.getMessageById(quietWaitNoticeId(next, TURN_END))).toBeUndefined()
  })

  it('leaves a notice whose timer fires after Orca closed its database to the next process', async () => {
    silentTurn()
    host.dbClosed = true
    expect(() => host.advanceTo(GRACE_END)).not.toThrow()
    expect(host.timers.filter((t) => !t.cancelled)).toEqual([])
    // The stored rest outlived the process: the next one's adopter re-arms it from there.
    await host.restart({ [PANE]: heldRow(TURN_END) })
    host.advanceTo(GRACE_END + MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
  })

  it('looks again at a notice whose check threw, and sends it once', () => {
    silentTurn()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(host.rows, 'get').mockImplementationOnce(() => {
      throw new Error('status store unavailable')
    })
    host.advanceTo(GRACE_END)
    expect(host.quietNotices()).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      '[orchestration] a quiet-wait check failed',
      PANE,
      expect.any(Error)
    )
    host.advanceTo(GRACE_END + RECHECK)
    host.advanceTo(GRACE_END + 60 * MINUTE)
    expect(host.quietNotices()).toHaveLength(1)
    warn.mockRestore()
  })

  it('redacts credentials in the command and last words, in mail and in a paired relay', async () => {
    const held = heldRow(TURN_END, {
      backgroundCommands: [`./rig/soak.sh --token ${TOKEN}`],
      lastAssistantMessage: `Started with ${TOKEN} and ${CAPABILITY}.`
    })
    silentTurn(held)
    host.advanceTo(GRACE_END)
    const [notice] = host.quietNotices()
    expect(notice.body).toContain('[redacted:github-token]')
    expect(notice.body).not.toContain(TOKEN)
    expect(notice.body).not.toContain(CAPABILITY)

    host.close()
    vi.setSystemTime(TURN_START)
    host = new QuietWaitHost()
    host.db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments (
           dispatch_id, home_run_id, task_id, home_peer_fingerprint, runtime_epoch,
           pane_key, process_incarnation, state, depth
         ) VALUES ('ctx_remote', 'run_home', 'task_home', 'peer', 'epoch', ?, 'incarnation_1', 'ready', 1)`
      )
      .run(PANE)
    host.db.completeDispatch(host.dispatchId)
    silentTurn(held)
    host.advanceTo(GRACE_END)
    const relayed = host.db.db
      .prepare("SELECT payload FROM federation_relay_items WHERE dispatch_id = 'ctx_remote'")
      .all()
      .map((item) => String(item.payload))
    expect(relayed).toHaveLength(1)
    expect(relayed[0]).toContain('went quiet waiting on its background task')
    expect(relayed[0]).not.toContain(TOKEN)
    expect(relayed[0]).not.toContain(CAPABILITY)
  })
})
