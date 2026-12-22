import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionExecutionLocation } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  readCoordinatorMailCount,
  readCoordinatorMailSnapshot
} from '../../db/messages/dispatch-read-mail'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { chatWorkerTurnStopReporter, observeChatWorkerWorking } from './chat-worker-turn-stops'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { resolveDeliverableLocalDispatch } from '../../../rpc/methods/orchestration/messaging/send-dispatch-target'
import { redirectedFromDispatchId } from '../../../rpc/methods/orchestration/messaging/send-recipient-warning'
import { observeWorker } from './worker-presence-report'
import { approvalReportId, reportWorkerApprovalClosed } from './worker-turn-stop-report'
import { describeStop } from './worker-turn-stop-wording'

const WORKER_SESSION = createOrcaSessionId(() => '11111111-1111-4111-8111-111111111111')
const COORDINATOR_SESSION = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')
const WORKER_ADDRESS = formatOrcaSessionAddress(WORKER_SESSION)
const COORDINATOR_ADDRESS = formatOrcaSessionAddress(COORDINATOR_SESSION)
const SESSION_SCOPE: AgentSessionExecutionLocation = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceId: 'repo::/w',
  workspaceKind: 'git-worktree'
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the two runtime lookups these routing helpers read.
const RUNTIME_STUB = {
  getLiveTerminalPaneKey: () => null,
  getTerminalProcessIncarnation: () => null
} as unknown as OrcaRuntimeService

describe('post-reply idle-stop dedupe for open chat workers', () => {
  let db: OrchestrationDb
  let runId: string
  let taskId: string
  let dispatchId: string
  let clock: number
  let pendingTimers: (() => void)[]

  beforeEach(() => {
    clock = Date.UTC(2026, 10, 25, 18, 0, 0)
    pendingTimers = []
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'open chat worker follow-ups',
      coordinatorHandle: COORDINATOR_ADDRESS,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: COORDINATOR_SESSION
    })
    runId = run.id
    taskId = db.createTask({ spec: 'investigate and stay open for follow-ups', runId }).id
    dispatchId = db.createDispatchContext({
      taskId,
      assigneeHandle: WORKER_ADDRESS,
      creator: {
        kind: 'session',
        orcaSessionId: COORDINATOR_SESSION
      },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
  })

  afterEach(() => {
    db.close()
  })

  function flushTimers(): void {
    for (const run of pendingTimers.splice(0)) {
      run()
    }
  }

  function createReporter() {
    return chatWorkerTurnStopReporter(
      {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: () => {}
      },
      (run) => {
        pendingTimers.push(run)
        return () => {
          const idx = pendingTimers.indexOf(run)
          if (idx !== -1) {
            pendingTimers.splice(idx, 1)
          }
        }
      },
      async () => null,
      undefined,
      () => clock
    )
  }

  function completeTurn(reporter: ReturnType<typeof createReporter>, turnId: string): void {
    reporter.onTurnAttention(
      {
        type: 'completion',
        completion: {
          scope: SESSION_SCOPE,
          sessionId: WORKER_SESSION,
          turnId,
          outcome: 'success',
          completedAt: clock
        }
      },
      () => ({ status: 'idle', lastAssistantMessage: 'Done.' })
    )
    flushTimers()
  }

  function sendCoordinatorMail(subject: string) {
    const mail = db.insertMessage({
      from: COORDINATOR_ADDRESS,
      to: `dispatch:${dispatchId}`,
      subject,
      body: `Please check ${subject}`,
      type: 'status',
      runId
    })
    db.markAsRead([mail.id], { kind: 'session', sessionId: WORKER_SESSION })
    return mail
  }

  function stopEscalations(): string[] {
    return db.db
      .prepare(
        `SELECT subject FROM messages
          WHERE to_handle = ? AND subject = 'Worker stopped without reporting'
          ORDER BY sequence ASC`
      )
      .all(`run:${runId}`)
      .map((row) => String(row.subject))
  }

  it('stays quiet when an open chat worker consumes coordinator mail, replies or sends outbound status, and finishes cleanly', () => {
    const reporter = createReporter()

    // First coordinator message answered via outbound status to the Run mailbox.
    sendCoordinatorMail('step 1')
    observeChatWorkerWorking(WORKER_SESSION, {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: () => {}
    })
    db.insertMessage({
      from: WORKER_ADDRESS,
      senderDispatchId: dispatchId,
      to: `run:${runId}`,
      subject: 'Step 1 findings',
      body: 'Found the root cause; keeping Dispatch open for follow-up.',
      type: 'status',
      runId
    })
    completeTurn(reporter, 'turn-1')
    expect(stopEscalations()).toEqual([])

    // A later user chat turn with no new coordinator mail stays quiet too.
    completeTurn(reporter, 'turn-user')
    expect(stopEscalations()).toEqual([])

    // Second coordinator message answered via threaded reply (orca orchestration reply / --thread-id).
    const followUp = sendCoordinatorMail('step 2')
    db.insertMessage({
      from: `dispatch:${dispatchId}`,
      to: COORDINATOR_ADDRESS,
      subject: `Re: ${followUp.subject}`,
      body: 'Verified step 2 as well.',
      type: 'status',
      threadId: followUp.id,
      payload: JSON.stringify({ requestId: followUp.id }),
      runId
    })
    completeTurn(reporter, 'turn-2')
    expect(stopEscalations()).toEqual([])
  })

  it('reports an idle finish after coordinator mail redirected to the Run the worker coordinates, not helper mail', () => {
    const reporter = createReporter()
    sendCoordinatorMail('first')
    completeTurn(reporter, 'turn-first')
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])

    const coordinatedRun = otherRun({ session: WORKER_SESSION })
    const redirect = resolveDeliverableLocalDispatch(RUNTIME_STUB, db, dispatchId)
    expect(redirect).toMatchObject({
      to: `run:${coordinatedRun}`,
      runId: coordinatedRun,
      warning: { code: 'recipient_run_bound_redirect', recipient: `dispatch:${dispatchId}` }
    })
    const redirected = db.insertMessage({
      from: COORDINATOR_ADDRESS,
      to: redirect.to,
      redirectedFromDispatchId: redirectedFromDispatchId(redirect.warning),
      subject: 'redirected follow-up',
      body: 'Check after the worker created its own Run',
      type: 'status',
      runId: redirect.runId
    })
    db.markAsRead([redirected.id], { kind: 'session', sessionId: WORKER_SESSION })
    expect(readCoordinatorMailCount(db, dispatchId)).toBe(2)
    completeTurn(reporter, 'turn-redirected')
    expect(stopEscalations()).toEqual([
      'Worker stopped without reporting',
      'Worker stopped without reporting'
    ])

    const helper = db.createDispatchContext({
      taskId: db.createTask({ spec: 'helper work', runId: coordinatedRun }).id,
      assigneeHandle: 'term_helper',
      creator: { kind: 'session', orcaSessionId: WORKER_SESSION },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    // A helper's status sent to the Dispatch mailbox is redirected to the same Run, but stays a worker's.
    const helperReport = db.insertMessage({
      from: `dispatch:${helper.id}`,
      to: redirect.to,
      redirectedFromDispatchId: redirectedFromDispatchId(redirect.warning),
      subject: 'helper status',
      body: 'Still working',
      type: 'status',
      runId: redirect.runId
    })
    db.markAsRead([helperReport.id], { kind: 'session', sessionId: WORKER_SESSION })
    expect(readCoordinatorMailCount(db, dispatchId)).toBe(2)
    db.completeDispatch(helper.id)
    completeTurn(reporter, 'turn-helper-mail')
    expect(stopEscalations()).toHaveLength(2)
  })

  it('keeps consumed redirected mail for the Dispatch when its coordinated Run goes to another terminal', () => {
    const reporter = createReporter()
    sendCoordinatorMail('first')
    completeTurn(reporter, 'turn-first')
    expect(stopEscalations()).toHaveLength(1)

    const coordinatedRun = otherRun({ session: WORKER_SESSION })
    const redirect = resolveDeliverableLocalDispatch(RUNTIME_STUB, db, dispatchId)
    expect(redirect.to).toBe(`run:${coordinatedRun}`)
    const redirected = db.insertMessage({
      from: COORDINATOR_ADDRESS,
      to: redirect.to,
      redirectedFromDispatchId: redirectedFromDispatchId(redirect.warning),
      subject: 'redirected follow-up',
      body: 'Check before the Run moves to another terminal',
      type: 'status',
      runId: redirect.runId
    })
    db.markAsRead([redirected.id], { kind: 'session', sessionId: WORKER_SESSION })
    completeTurn(reporter, 'turn-redirected')
    expect(stopEscalations()).toHaveLength(2)

    // Another terminal now coordinates the Run; the worker reads new mail at its own Dispatch mailbox.
    db.db
      .prepare(
        `UPDATE runs
            SET coordinator_handle = 'term_other', coordinator_pane_key = NULL,
                coordinator_orca_session_id = NULL, coordinator_orca_session_id_generation = NULL,
                consumer_generation = consumer_generation + 1
          WHERE id = ?`
      )
      .run(coordinatedRun)
    expect(resolveDeliverableLocalDispatch(RUNTIME_STUB, db, dispatchId).to).toBe(
      `dispatch:${dispatchId}`
    )
    sendCoordinatorMail('after handover')
    expect(readCoordinatorMailCount(db, dispatchId)).toBe(3)
    completeTurn(reporter, 'turn-after-handover')
    expect(stopEscalations()).toHaveLength(3)
  })

  it('does not count unrelated mail in the Run the worker coordinates', () => {
    const reporter = createReporter()
    sendCoordinatorMail('first')
    completeTurn(reporter, 'turn-first')
    expect(stopEscalations()).toHaveLength(1)
    const before = readCoordinatorMailSnapshot(db, dispatchId)

    const coordinatedRun = otherRun({ session: WORKER_SESSION })
    const unrelated = db.insertMessage({
      from: 'term_independent',
      to: `run:${coordinatedRun}`,
      subject: 'unrelated status',
      body: 'Status from an independent chat with no Dispatch',
      type: 'status',
      runId: coordinatedRun
    })
    db.markAsRead([unrelated.id], { kind: 'session', sessionId: WORKER_SESSION })
    const after = readCoordinatorMailSnapshot(db, dispatchId)
    expect(after).toEqual(before)
    expect(after.latestCoordinatorSequence).toBeLessThan(unrelated.sequence)
    completeTurn(reporter, 'turn-unrelated')
    expect(stopEscalations()).toHaveLength(1)
  })

  it('still escalates when an open chat worker consumes coordinator mail and finishes without sending an outbound reply', () => {
    const reporter = createReporter()
    sendCoordinatorMail('silent turn')

    // System-authored approval notices and worker heartbeats do not count as an outbound report.
    const dispatch = db.getDispatchContextById(dispatchId)!
    db.insertMessage({
      id: approvalReportId(dispatchId, 'prompt-1'),
      from: WORKER_ADDRESS,
      senderDispatchId: dispatchId,
      to: `run:${runId}`,
      subject: 'Worker is waiting for permission',
      body: 'Permission prompt',
      type: 'escalation',
      runId
    })
    reportWorkerApprovalClosed(
      db,
      dispatch,
      {
        from: WORKER_ADDRESS,
        approval: {
          v: 1,
          approvalId: 'prompt-1',
          state: 'answered',
          worker: { handle: WORKER_ADDRESS, dispatchId, taskId },
          allowedActions: [],
          summary: { title: 'Run check', detail: null, reason: null },
          outcome: { decision: 'allow', by: 'person', reason: null, reasonDelivered: false }
        }
      },
      { notify: () => {} }
    )
    db.insertMessage({
      from: WORKER_ADDRESS,
      to: `run:${runId}`,
      subject: 'heartbeat',
      type: 'heartbeat',
      runId
    })

    completeTurn(reporter, 'turn-silent')
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])
  })

  it('still escalates when the worker replies to the first coordinator mail, then finishes a second coordinator mail without replying', () => {
    const reporter = createReporter()

    const first = sendCoordinatorMail('question 1')
    db.insertMessage({
      from: WORKER_ADDRESS,
      senderDispatchId: dispatchId,
      to: `run:${runId}`,
      subject: 'Re: question 1',
      body: 'Answered first mail.',
      type: 'status',
      threadId: first.id,
      runId
    })
    completeTurn(reporter, 'turn-first')
    expect(stopEscalations()).toEqual([])

    const second = sendCoordinatorMail('question 2')
    // Threaded mail addressed to a non-coordinator peer does not answer the coordinator.
    db.insertMessage({
      from: WORKER_ADDRESS,
      senderDispatchId: dispatchId,
      to: 'term_sibling',
      subject: 'Peer note',
      body: 'Not sent to coordinator',
      type: 'status',
      threadId: second.id,
      runId
    })
    completeTurn(reporter, 'turn-second-silent')
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])
  })

  it('still escalates when coordinator mail is consumed out of order and an older message becomes read during the quiet window', () => {
    const reporter = createReporter()

    // Insert `skipped` before `first` and leave it unread until the quiet window so a count-based
    // slice(0, mailTaken) lookup would mistakenly select the already-answered `first`.
    const skipped = db.insertMessage({
      from: COORDINATOR_ADDRESS,
      to: `dispatch:${dispatchId}`,
      subject: 'skipped for now',
      body: 'Unread earlier sequence',
      type: 'status',
      runId
    })
    const first = sendCoordinatorMail('first')
    db.insertMessage({
      from: WORKER_ADDRESS,
      senderDispatchId: dispatchId,
      to: `run:${runId}`,
      subject: `Re: ${first.subject}`,
      body: 'Answered first.',
      type: 'status',
      threadId: first.id,
      runId
    })
    completeTurn(reporter, 'turn-1')
    expect(stopEscalations()).toEqual([])

    const third = sendCoordinatorMail('third consumed first')

    // Turn ends without answering `third`; before the quiet timer fires, `skipped` is marked read.
    reporter.onTurnAttention(
      {
        type: 'completion',
        completion: {
          scope: SESSION_SCOPE,
          sessionId: WORKER_SESSION,
          turnId: 'turn-out-of-order',
          outcome: 'success',
          completedAt: clock
        }
      },
      () => ({ status: 'idle', lastAssistantMessage: 'Done.' })
    )
    expect(first.sequence).toBeGreaterThan(skipped.sequence)
    expect(third.sequence).toBeGreaterThan(first.sequence)
    db.markAsRead([skipped.id], { kind: 'session', sessionId: WORKER_SESSION })
    flushTimers()
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])
  })

  it('does not count a prior turn status when turn start is unknown or within the same second', () => {
    db.insertMessage({
      from: WORKER_ADDRESS,
      senderDispatchId: dispatchId,
      to: `run:${runId}`,
      subject: 'Earlier turn status',
      body: 'Sent in a prior turn before restart',
      type: 'status',
      runId
    })

    // First observed turn on a fresh reporter has unknown turn start and no consumed mail.
    const reporter = createReporter()
    completeTurn(reporter, 'turn-unknown-start')
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])

    // On a fresh open Dispatch with no consumed mail, a cancelled turn at .900s that sent a status
    // must not suppress the next silent turn in the exact same second (.950s).
    const secondSession = createOrcaSessionId(() => '33333333-3333-4333-8333-333333333333')
    const secondWorkerAddress = formatOrcaSessionAddress(secondSession)
    const secondTaskId = db.createTask({ spec: 'same-second sequence watermark', runId }).id
    const secondDispatchId = db.createDispatchContext({
      taskId: secondTaskId,
      assigneeHandle: secondWorkerAddress,
      creator: { kind: 'session', orcaSessionId: COORDINATOR_SESSION },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
    clock = Date.UTC(2026, 10, 25, 18, 0, 0, 100)
    observeChatWorkerWorking(secondSession, {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: () => {}
    })
    db.insertMessage({
      from: secondWorkerAddress,
      senderDispatchId: secondDispatchId,
      to: `run:${runId}`,
      subject: 'Cancelled turn status',
      body: 'Sent before cancellation in same second',
      type: 'status',
      runId
    })
    clock = Date.UTC(2026, 10, 25, 18, 0, 0, 900)
    reporter.onTurnAttention(
      {
        type: 'completion',
        completion: {
          scope: SESSION_SCOPE,
          sessionId: secondSession,
          turnId: 'turn-cancelled-same-sec',
          outcome: 'cancellation',
          completedAt: clock
        }
      },
      () => ({ status: 'idle', lastAssistantMessage: '' })
    )
    clock = Date.UTC(2026, 10, 25, 18, 0, 0, 950)
    reporter.onTurnAttention(
      {
        type: 'completion',
        completion: {
          scope: SESSION_SCOPE,
          sessionId: secondSession,
          turnId: 'turn-silent-same-sec',
          outcome: 'success',
          completedAt: clock
        }
      },
      () => ({ status: 'idle', lastAssistantMessage: 'Done.' })
    )
    flushTimers()
    expect(stopEscalations()).toEqual([
      'Worker stopped without reporting',
      'Worker stopped without reporting'
    ])

    // A valid report sent in the new turn within the same second (.980s) still suppresses escalation.
    const mail = db.insertMessage({
      from: COORDINATOR_ADDRESS,
      to: `dispatch:${secondDispatchId}`,
      subject: 'same-second follow-up',
      body: 'Check status',
      type: 'status',
      runId
    })
    db.markAsRead([mail.id], { kind: 'session', sessionId: secondSession })
    clock = Date.UTC(2026, 10, 25, 18, 0, 0, 980)
    db.insertMessage({
      from: secondWorkerAddress,
      senderDispatchId: secondDispatchId,
      to: `run:${runId}`,
      subject: 'Same-second valid status',
      body: 'Sent after turn boundary in same second',
      type: 'status',
      runId
    })
    reporter.onTurnAttention(
      {
        type: 'completion',
        completion: {
          scope: SESSION_SCOPE,
          sessionId: secondSession,
          turnId: 'turn-reported-same-sec',
          outcome: 'success',
          completedAt: clock
        }
      },
      () => ({ status: 'idle', lastAssistantMessage: 'Done.' })
    )
    flushTimers()
    expect(stopEscalations()).toHaveLength(2)
  })

  it('does not treat an earlier remote reply on the same thread as answering a newer coordinator message', () => {
    const remoteTarget = {
      kind: 'remote' as const,
      attachment: { dispatch_id: 'dsp_remote', task_id: 'task_remote' }
    }
    const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }

    const first = db.insertMessage({
      from: COORDINATOR_ADDRESS,
      to: 'dispatch:dsp_remote',
      subject: 'remote q1',
      body: 'First question',
      type: 'status',
      threadId: 'thread_shared',
      runId
    })
    db.markAsRead([first.id], { kind: 'terminal', handle: 'term_remote' })
    const earlyReply = db.enqueueFederationRelay({
      dispatchId: 'dsp_remote',
      direction: 'to_home',
      kind: 'status',
      payload: JSON.stringify({
        from: 'term_remote',
        subject: 'Re: remote q1',
        body: 'First answer',
        type: 'status',
        threadId: 'thread_shared'
      })
    })
    db.db
      .prepare(
        "UPDATE federation_relay_items SET created_at = datetime('now', '-10 seconds') WHERE dispatch_id = ? AND sequence = ?"
      )
      .run('dsp_remote', earlyReply.sequence)

    const second = db.insertMessage({
      from: COORDINATOR_ADDRESS,
      to: 'dispatch:dsp_remote',
      subject: 'remote q2',
      body: 'Follow-up on same thread',
      type: 'status',
      threadId: 'thread_shared',
      runId
    })
    db.markAsRead([second.id], { kind: 'terminal', handle: 'term_remote' })

    expect(
      observeWorker(
        db,
        remoteTarget,
        {
          presence: 'at-rest',
          fence: 'remote-turn-2',
          legacyStopKey: 'remote-turn-2',
          rest: {
            from: 'term_remote',
            reason: 'finished',
            mailTaken: 2,
            latestCoordinatorSequence: second.sequence,
            lastOutput: 'Silent stop'
          }
        },
        deps
      )
    ).toBe(true)
  })

  it('still escalates errored, needs-input, and exited stops even after an outbound status message', () => {
    sendCoordinatorMail('work item')
    db.insertMessage({
      from: WORKER_ADDRESS,
      senderDispatchId: dispatchId,
      to: `run:${runId}`,
      subject: 'Progress note',
      body: 'Starting check',
      type: 'status',
      runId
    })
    const target = { kind: 'local' as const, dispatch: db.getDispatchContextById(dispatchId)! }
    const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }

    expect(
      observeWorker(
        db,
        target,
        {
          presence: 'at-rest',
          fence: 'err:1',
          legacyStopKey: 'err:1',
          rest: { from: WORKER_ADDRESS, reason: 'errored', lastOutput: 'Boom' }
        },
        deps
      )
    ).toBe(true)
    expect(
      observeWorker(
        db,
        target,
        {
          presence: 'at-rest',
          fence: 'prompt:1',
          legacyStopKey: 'prompt:1',
          rest: { from: WORKER_ADDRESS, reason: 'needs-input', awaitsReply: true, lastOutput: '?' }
        },
        deps
      )
    ).toBe(true)
    expect(
      observeWorker(
        db,
        target,
        {
          presence: 'gone',
          fence: 'exit:1',
          legacyStopKey: 'exit:1',
          gone: { from: WORKER_ADDRESS, reason: 'exited', cause: 'crashed', lastOutput: undefined }
        },
        deps
      )
    ).toBe(true)

    const subjects = db.db
      .prepare(
        `SELECT subject FROM messages
          WHERE to_handle = ? AND type = 'escalation' ORDER BY sequence ASC`
      )
      .all(`run:${runId}`)
      .map((row) => String(row.subject))
    expect(subjects).toEqual([
      'Worker stopped on an error without reporting',
      'Worker is waiting on a prompt',
      'Worker exited without reporting'
    ])
  })

  function startTurn(): void {
    observeChatWorkerWorking(WORKER_SESSION, {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: () => {}
    })
  }

  function workerReport(
    to: string,
    opts: { threadId?: string; type?: 'status' | 'escalation' | 'question' } = {}
  ) {
    return db.insertMessage({
      from: WORKER_ADDRESS,
      to,
      subject: 'Status',
      body: 'Still on it.',
      type: opts.type ?? 'status',
      ...(opts.threadId ? { threadId: opts.threadId } : {}),
      runId
    })
  }

  function otherRun(coordinator: {
    handle?: string
    session?: typeof COORDINATOR_SESSION
  }): string {
    return db.createRun({
      objective: 'another run',
      coordinatorHandle: coordinator.handle ?? null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: coordinator.session ?? null
    }).id
  }

  it("counts a reply to another Run's mailbox only when that Run's current coordinator is this worker's", () => {
    const reporter = createReporter()
    const sameCoordinatorRun = otherRun({ session: COORDINATOR_SESSION })
    const strangerRun = otherRun({ handle: 'term_stranger' })

    const question = sendCoordinatorMail('question')
    startTurn()
    workerReport(`run:${sameCoordinatorRun}`, { threadId: question.id })
    completeTurn(reporter, 'turn-other-run')
    expect(stopEscalations()).toEqual([])

    const next = sendCoordinatorMail('next')
    startTurn()
    workerReport(`run:${strangerRun}`, { threadId: next.id })
    completeTurn(reporter, 'turn-stranger-run')
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])
  })

  it('does not count a reply to a Run handed off from this coordinator to another', () => {
    const reporter = createReporter()
    const handedOff = otherRun({
      session: createOrcaSessionId(() => '44444444-4444-4444-8444-444444444444')
    })
    db.db
      .prepare('INSERT INTO run_coordinator_handles (run_id, terminal_handle) VALUES (?, ?)')
      .run(handedOff, COORDINATOR_ADDRESS)

    const question = sendCoordinatorMail('question')
    startTurn()
    workerReport(`run:${handedOff}`, { threadId: question.id })
    completeTurn(reporter, 'turn-handed-off-run')
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])
  })

  it("does not count a reply to a Run coordinated by a live worker of this worker's Run", () => {
    const reporter = createReporter()
    db.db.prepare("UPDATE runs SET coordinator_handle = 'term_lead' WHERE id = ?").run(runId)
    db.createDispatchContext({
      taskId: db.createTask({ spec: 'lead work', runId }).id,
      assigneeHandle: 'term_lead',
      creator: { kind: 'session', orcaSessionId: COORDINATOR_SESSION },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const leadRun = otherRun({ handle: 'term_lead' })

    const question = sendCoordinatorMail('question')
    startTurn()
    workerReport(`run:${leadRun}`, { threadId: question.id })
    completeTurn(reporter, 'turn-lead-run')
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])
  })

  it('counts a report that ends the exchange earlier in the turn, before coordinator mail the turn took later', () => {
    const reporter = createReporter()
    sendCoordinatorMail('first')
    startTurn()
    workerReport(`run:${runId}`, { type: 'escalation' })
    sendCoordinatorMail('keep waiting')
    completeTurn(reporter, 'turn-mail-after-report')
    expect(stopEscalations()).toEqual([])
  })

  it('still escalates when the coordinator answered the worker question in the turn and the worker stopped', () => {
    const reporter = createReporter()
    sendCoordinatorMail('first')
    startTurn()
    const question = workerReport(`run:${runId}`, { type: 'question' })
    const answer = db.insertMessage({
      from: COORDINATOR_ADDRESS,
      to: `dispatch:${dispatchId}`,
      subject: 'Re: question',
      body: 'Yes, go ahead.',
      type: 'status',
      threadId: question.id,
      replyTo: question.id,
      runId
    })
    db.markAsRead([answer.id], { kind: 'session', sessionId: WORKER_SESSION })
    completeTurn(reporter, 'turn-answer-not-acted-on')
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])
  })

  it('still escalates when a plain status came before new coordinator work the turn left unanswered', () => {
    const reporter = createReporter()
    sendCoordinatorMail('first')
    startTurn()
    workerReport(`run:${runId}`)
    sendCoordinatorMail('new work')
    completeTurn(reporter, 'turn-status-then-new-work')
    expect(stopEscalations()).toEqual(['Worker stopped without reporting'])
  })
})

describe('modelUnavailable CLI update guidance in describeStop', () => {
  const ctx = { task: 'investigate', taskId: 'task_1', dispatchId: 'ctx_1' }
  const stopFor = (facts: Record<string, unknown>, agentUpdate?: string) =>
    describeStop(
      {
        from: 'structworker_1',
        reason: 'errored',
        lastOutput: undefined,
        requestError: {
          text: "Agent couldn't use the selected model.",
          kind: 'modelUnavailable',
          ...(agentUpdate ? { agentUpdate } : {}),
          facts
        }
      },
      ctx
    )

  it('adds agent-named or generic CLI warning and skips duplicates when agentUpdate is set', () => {
    expect(stopFor({ agent: 'claude' })).toContain(
      'Warning: The user may need to update their Claude CLI to use this model.'
    )
    expect(stopFor({ agent: 42 })).toContain(
      'Warning: The user may need to update their CLI to use this model.'
    )
    expect(stopFor({ agent: 'omp' }, '18.1.9')).not.toContain(
      'Warning: The user may need to update'
    )
  })
})
