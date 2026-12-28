import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { WorkerBackgroundWaits } from './worker-background-waits'
import { RestartWorkerStopReporter } from './restart-worker-stop-reporter'
import { StructuredAgentSessionLaunchContinuationOnce } from '../../../agent-session/lifecycle/structured-agent-session-launch-continuation'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createRestTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { agentSessionRecordFixture } from '../../../../native-chat/testing/agent-session-record-test-fixture'
import { agentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { SELF_WAKE_FALLBACK_MS } from './chat-worker-background-wake'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { observeWorker } from './worker-presence-report'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../shared/agent-session/view/structured-agent-session-projection'

const PANE = 'tab_worker:11111111-1111-4111-8111-111111111111'
const HANDLE = 'term_worker'
const MINUTE = 60_000
const TURN_END = Date.UTC(2026, 10, 22, 6, 31)

type Timer = { at: number; run: () => void; cancelled: boolean }

function heldRow(since: number): AgentStatusIpcPayload {
  return {
    paneKey: PANE,
    tabId: 'tab_worker',
    worktreeId: 'repo::/w',
    connectionId: null,
    receivedAt: since,
    stateStartedAt: since - MINUTE,
    state: 'working',
    workingMode: 'monitoring',
    prompt: '',
    agentType: 'claude',
    backgroundCommands: ['./rig/soak.sh 3'],
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: since }
  }
}

function leadWorkingRow(at: number): AgentStatusIpcPayload {
  return {
    ...heldRow(at),
    workingMode: undefined,
    backgroundCommands: undefined,
    mainAgent: { state: 'working', stateStartedAt: at }
  }
}

describe('a worker waiting on its own background task', () => {
  let db: OrchestrationDb
  let dispatchId: string
  let runId: string
  let timers: Timer[]
  let row: AgentStatusIpcPayload | null
  let stopRequestedSince: (sessionId: string, since: number) => boolean
  let stopListeners: Set<(sessionId: string) => void>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TURN_END)
    db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'bg',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: `tab_c:${PANE.split(':')[1]}`
    })
    runId = run.id
    const task = db.tasks.createTask({ spec: 'run the soak', runId: run.id })
    dispatchId = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: HANDLE,
      assigneePaneKey: PANE,
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
    timers = []
    row = null
    stopRequestedSince = () => false
    stopListeners = new Set()
  })

  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  // One Orca process: a restart is a new one over the same database.
  function startOrca(
    incarnation = 'incarnation_1',
    retryGoneReport?: (id: string, retry: () => Promise<boolean>) => void
  ): WorkerBackgroundWaits {
    return new WorkerBackgroundWaits({
      getDb: () => db,
      retryGoneReport,
      isWaitingForMail: () => false,
      notify: () => {},
      backgroundStopRequestedSince: (sessionId, since) => stopRequestedSince(sessionId, since),
      onBackgroundStopRequested: (listener) => {
        stopListeners.add(listener)
        return () => stopListeners.delete(listener)
      },
      readHookRow: () => row,
      getHandle: () => HANDLE,
      getProcessIncarnation: () => incarnation,
      setTimer: (run, delayMs) => {
        const timer = { at: Date.now() + delayMs, run, cancelled: false }
        timers.push(timer)
        return { cancel: () => (timer.cancelled = true) }
      }
    })
  }

  function advanceTo(at: number): void {
    vi.setSystemTime(at)
    for (const timer of timers.splice(0)) {
      if (timer.cancelled) {
        continue
      }
      if (timer.at <= at) {
        timer.run()
      } else {
        timers.push(timer)
      }
    }
  }

  function escalations(): { subject: string; body: string }[] {
    return db.db
      .prepare(
        `SELECT subject, body FROM messages
          WHERE to_handle = ? AND type = 'escalation' ORDER BY rowid`
      )
      .all(`run:${runId}`)
      .map((message) => ({ subject: String(message.subject), body: String(message.body) }))
  }

  it('reports a lead turn that failed under its background task once, across a restart', () => {
    const errors = () =>
      escalations()
        .filter((m) => m.subject === 'Worker stopped on an error without reporting')
        .map((m) => m.body)
    const orca = startOrca()
    row = heldRow(TURN_END)
    orca.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 0 })
    const failedAt = TURN_END + 10 * MINUTE
    // The task's notification woke the lead and its request failed; another task keeps the pane working.
    row = {
      ...heldRow(failedAt),
      lastAssistantMessage: 'API Error: 503 All accounts are temporarily unavailable.',
      mainAgent: { state: 'done', outcome: 'failure', stateStartedAt: failedAt }
    }
    orca.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 1 })
    expect(errors()).toHaveLength(1)
    expect(errors()[0]).toContain(`Worker ${HANDLE} ended its turn on an error without sending`)
    expect(errors()[0]).toContain('API Error: 503')

    orca.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 2 })
    // A restart remints the process id and its sweep reads the same restored row.
    const restarted = startOrca('incarnation_after_restart')
    restarted.observe({
      kind: 'seeded',
      paneKey: PANE,
      workspace: { worktreeId: 'repo::/w', sshHostId: null },
      phase: 'working',
      at: 3
    })
    expect(restarted.reportFailedLeadTurn(PANE)).toBe(true)
    // A prompt in between, then the all-clear of the same failed turn, report it under the same fence.
    const target = {
      kind: 'local' as const,
      dispatch: db.dispatches.getDispatchContextById(dispatchId)!
    }
    const reportDeps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    observeWorker(
      db,
      target,
      {
        presence: 'at-rest',
        fence: 'prompt:1',
        legacyStopKey: 'prompt:1',
        rest: { from: HANDLE, reason: 'needs-input', lastOutput: undefined }
      },
      reportDeps
    )
    observeWorker(
      db,
      target,
      {
        presence: 'at-rest',
        fence: `failed-lead:${failedAt}`,
        legacyStopKey: 'all-clear',
        rest: { from: HANDLE, reason: 'errored', lastOutput: 'API Error: 503' }
      },
      reportDeps
    )
    advanceTo(TURN_END + 120 * MINUTE)
    expect(errors()).toHaveLength(1)
    expect(
      escalations().filter((m) => m.subject === 'Worker is still waiting on its background task')
    ).toEqual([])

    // The lead's next turn, still under the live task, is work again.
    row = leadWorkingRow(TURN_END + 121 * MINUTE)
    restarted.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 4 })
    expect(readWorkerPresence(db, dispatchId)?.presence).toBe('working')
  })

  describe('a chat worker whose background task ends while its chat is idle', () => {
    const SESSION = '22222222-2222-4222-8222-222222222222'
    const CHAT_PANE = chatPaneKey(SESSION)
    let chatDispatch: string

    beforeEach(() => {
      if (!isOrcaSessionId(SESSION)) {
        throw new Error('test session id must be an Orca session id')
      }
      chatDispatch = db.dispatches.createDispatchContext({
        taskId: db.tasks.createTask({ spec: 'watch CI', runId }).id,
        assigneeHandle: formatOrcaSessionAddress(SESSION),
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER
      }).id
    })

    function chatRow(
      state: 'working' | 'done',
      agentType: string,
      outcome: 'success' | 'cancellation' = 'success'
    ): AgentStatusIpcPayload {
      return {
        ...heldRow(TURN_END),
        paneKey: CHAT_PANE,
        tabId: structuredAgentSessionTabId(SESSION),
        structuredHost: 'owned',
        agentType,
        backgroundCommands: ['gh pr checks 1 --watch'],
        ...(state === 'done' ? { state: 'done', workingMode: undefined } : {}),
        mainAgent: { state: 'done', outcome, stateStartedAt: TURN_END }
      }
    }

    /** The wait is seen, then its tasks end with the chat idle on `ended`. */
    function endWait(agentType: string, ended = chatRow('done', agentType)): WorkerBackgroundWaits {
      const orca = startOrca()
      row = chatRow('working', agentType)
      orca.observe({
        kind: 'observed',
        paneKey: CHAT_PANE,
        workspace: null,
        phase: 'working',
        at: 0
      })
      row = ended
      const workspace = { worktreeId: 'repo::/w', sshHostId: null }
      orca.observe({
        kind: 'moved',
        paneKey: CHAT_PANE,
        workspace,
        from: 'working',
        to: 'done',
        at: 1,
        transition: null
      })
      orca.observe({ kind: 'observed', paneKey: CHAT_PANE, workspace: null, phase: 'done', at: 2 })
      return orca
    }

    const workerMail = () =>
      db.db
        .prepare('SELECT from_handle, body FROM messages WHERE to_handle = ? ORDER BY sequence')
        .all(`dispatch:${chatDispatch}`)
        .map((m) => ({ from: String(m.from_handle), body: String(m.body) }))

    it('wakes a Codex worker once through its own Dispatch, naming the command', () => {
      endWait('codex')
      expect(workerMail()).toEqual([
        { from: BACKGROUND_WAKE_SENDER, body: expect.stringContaining('gh pr checks 1 --watch') }
      ])
    })

    it('lets kept-agent replay cancel a re-armed fallback across restart without double-waking', () => {
      endWait('antigravity')
      expect(workerMail()).toEqual([])

      row = null
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      expect(workerMail()).toEqual([])

      // Kept-agent replay arrives after arm() and shows the agent already woke itself.
      row = {
        ...chatRow('done', 'antigravity'),
        mainAgent: { state: 'done', outcome: 'success', stateStartedAt: TURN_END + 3_000 }
      }
      restarted.observe({
        kind: 'observed',
        paneKey: CHAT_PANE,
        workspace: null,
        phase: 'done',
        at: 4
      })

      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    function recordUnseededWait(): WorkerBackgroundWaits {
      row = { ...chatRow('working', 'pi'), turnStartedAt: TURN_END - MINUTE }
      startOrca().observe({
        kind: 'observed',
        paneKey: CHAT_PANE,
        workspace: null,
        phase: 'working',
        at: 0
      })
      row = null
      return startOrca('incarnation_after_restart')
    }

    it('reports a lost background wait once, only after the host confirms the agent is gone', async () => {
      const restarted = recordUnseededWait()
      const verdict = Promise.withResolvers<'exited'>()
      const armed = restarted.arm(db, chatDispatch, () => verdict.promise)?.()
      expect(escalations()).toEqual([])
      verdict.resolve('exited')
      await armed
      expect(escalations()).toHaveLength(1)
      expect(escalations()[0].body).toContain('exited (process ended)')
      expect(workerMail()).toEqual([])
      await startOrca('another_restart').arm(db, chatDispatch, async () => 'exited')?.()
      expect(escalations()).toHaveLength(1)
    })

    it('keeps the lost wait report for retry if its first mail write rolls back', async () => {
      recordUnseededWait()
      const retries: (() => Promise<boolean>)[] = []
      const restarted = startOrca('restart', (_, retry) => retries.push(retry))
      db.db.exec(`CREATE TEMP TRIGGER fail_report BEFORE INSERT ON messages
        BEGIN SELECT RAISE(ROLLBACK, 'transient report failure'); END`)
      await restarted.arm(db, chatDispatch, async () => 'exited')?.()
      expect(escalations()).toEqual([])
      expect(readWorkerPresence(db, chatDispatch)?.presence).toBe('gone')
      expect(retries).toHaveLength(1)
      db.db.exec('DROP TRIGGER fail_report')
      await retries[0]()
      await retries[0]()
      expect(escalations()).toHaveLength(1)
      expect(readWorkerPresence(db, chatDispatch)?.report).toBeNull()
    })

    it.each([
      'exited',
      'successor offered',
      'cleared',
      'resuming',
      'offered',
      'live',
      'unverifiable'
    ] as const)('checks direct death evidence after reattachment: %s', async (state) => {
      const rig = await createRestTestRig()
      const record = agentSessionRecordFixture({ sessionId: SESSION, provider: 'codex' })
      record.lastRunPlacement = { kind: 'direct', fence: 1 }
      vi.spyOn(rig.store, 'getRecord').mockImplementation(() => record)
      vi.spyOn(rig.store, 'getConversation').mockImplementation(() =>
        agentSessionConversationView(record)
      )
      setStructuredAgentSessionHost(rig.host)
      try {
        const restarted = recordUnseededWait()
        const launch = new StructuredAgentSessionLaunchContinuationOnce()
        const goneCut = Promise.withResolvers<ReadonlySet<string>>()
        vi.spyOn(launch, 'done', 'get').mockResolvedValue({
          continued: new Set(),
          cutByLastRun: new Set(),
          automatic: false,
          goneCut: goneCut.promise
        })
        const restart = () =>
          new RestartWorkerStopReporter({
            runtimeId: 'test-runtime',
            launch,
            getDb: () => db,
            reportDeps: { getDb: () => db, isWaitingForMail: () => false, notify: () => {} },
            messageWaiters: { onWaitEnded: () => () => {} },
            getRestartResume: () => ({
              settleStartup: () => {},
              isResumingThisStart: () => state === 'resuming'
            }),
            getTurnStops: () => ({
              backgroundWaits: restarted,
              reportRestingPane: async () => {}
            }),
            reportUnconfirmedStart: async () => {},
            observeAgentExit: () => {},
            notifyOffersChanged: () => {}
          }).reportOnce()
        const successor = '33333333-3333-4333-8333-333333333333'
        vi.spyOn(rig.store, 'latestClearedFrom').mockImplementation((id) =>
          id === successor ? SESSION : null
        )
        const offers = vi.spyOn(rig.host.restartResume, 'offeredCuts').mockResolvedValue(new Map())
        const first = restart()
        goneCut.resolve(new Set())
        await first
        expect(escalations()).toEqual([])
        record.lease.deathEvidence = {
          kind: 'pid-absent',
          detail: 'gone',
          observedAt: TURN_END,
          ownerFence: 1
        }
        if (state === 'cleared') {
          record.conversationCommand = {
            command: 'clear',
            state: 'completed',
            phase: 'committed',
            replacementSessionId: successor,
            operationId: 'clear',
            callerKey: 'caller'
          }
        }
        if (state === 'live') {
          vi.spyOn(rig.host.reads, 'agentRunning').mockReturnValue(true)
        }
        if (state === 'unverifiable') {
          record.lease.deathEvidence = null
        }
        if (state === 'offered') {
          offers.mockResolvedValue(new Map([[SESSION, { cause: 'crash', turnId: 'turn' }]]))
        }
        if (state === 'successor offered') {
          offers
            .mockResolvedValueOnce(new Map())
            .mockResolvedValue(new Map([[successor, { cause: 'crash', turnId: 'turn' }]]))
        }
        await restart()
        await restart()
        expect(escalations()).toHaveLength(state === 'exited' ? 1 : 0)
        expect(workerMail()).toEqual([])
        if (state !== 'exited') {
          expect(readWorkerPresence(db, chatDispatch)?.report).not.toBeNull()
        }
      } finally {
        setStructuredAgentSessionHost(null)
        await rig.dispose()
      }
    })

    it('reports a proven exit although the worker sent a status in the waiting turn', async () => {
      const restarted = recordUnseededWait()
      db.messages.insertMessage({
        from: `dispatch:${chatDispatch}`,
        to: `run:${runId}`,
        type: 'status',
        subject: 'Watching CI',
        runId
      })
      await restarted.arm(db, chatDispatch, async () => 'exited')?.()
      expect(escalations()).toHaveLength(1)
      await startOrca('another_restart').arm(db, chatDispatch, async () => 'exited')?.()
      expect(escalations()).toHaveLength(1)
    })

    it('settles the wait of a closed Dispatch without asking for its agent', async () => {
      const restarted = recordUnseededWait()
      db.dispatchCompletion.failDispatch(chatDispatch, 'stopped')
      expect(readWorkerPresence(db, chatDispatch)?.report).not.toBeNull()
      const liveness = vi.fn(async () => 'exited' as const)
      await restarted.arm(db, chatDispatch, liveness)?.()
      expect(liveness).not.toHaveBeenCalled()
      expect(readWorkerPresence(db, chatDispatch)?.report).toBeNull()
      expect([...escalations(), ...workerMail()]).toEqual([])
    })

    it('does not report a wait superseded by a new turn while the host is answering', async () => {
      const restarted = recordUnseededWait()
      const verdict = Promise.withResolvers<'exited'>()
      const armed = restarted.arm(db, chatDispatch, () => verdict.promise)?.()
      row = {
        ...chatRow('working', 'pi'),
        mainAgent: { state: 'working', stateStartedAt: TURN_END + 1 }
      }
      verdict.resolve('exited')
      await armed
      expect(escalations()).toEqual([])
    })

    it('does not wake a worker explicitly asked to stop via fallback timer or restart recovery', () => {
      endWait('antigravity')
      expect(workerMail()).toEqual([])

      db.db
        .prepare("INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'stopping')")
        .run(chatDispatch)
      db.workerStops.markWorkerStopUnknown(chatDispatch, 'stop unproven')
      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])

      row = null
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      advanceTo(TURN_END + 2 * SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })
  })
})
