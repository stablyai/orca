import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { sessionWorkerAgentState } from '../../../../../shared/orchestration-session-workers'
import { sessionWorkerBackgroundWait } from '../../../rpc/methods/orchestration/worker/session-worker-background-wait'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import {
  backgroundStopRequestedSince,
  noteBackgroundDismissed,
  onBackgroundStopRequested
} from '../../../../native-chat/agent-session-wire/termination/background-stop-requests'
import { cancelStructuredAgentSessionTurn } from '../../../../native-chat/agent-session-wire/operations/structured-agent-session-host-mutations'
import { WorkerBackgroundWaits } from './worker-background-waits'
import { chatWaitsOnBackground } from './worker-background-wait-rows'
import { SELF_WAKE_FALLBACK_MS, chatBackgroundExitWake } from './chat-worker-background-wake'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { ACP_LAUNCH_SPECS } from '../../../../acp/launch/acp-launch-registry'
import { observeWorker, reconsiderWorkerRest } from './worker-presence-report'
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
  let dismissedSince: (sessionId: string, since: number) => boolean
  let dismissListeners: Set<(sessionId: string) => void>

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TURN_END)
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'bg',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: `tab_c:${PANE.split(':')[1]}`
    })
    runId = run.id
    const task = db.createTask({ spec: 'run the soak', runId: run.id })
    dispatchId = db.createDispatchContext({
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
    dismissedSince = () => false
    dismissListeners = new Set()
  })

  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  // One Orca process: a restart is a new one over the same database.
  function startOrca(incarnation = 'incarnation_1'): WorkerBackgroundWaits {
    return new WorkerBackgroundWaits({
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: () => {},
      backgroundStopRequestedSince: (sessionId, since) => stopRequestedSince(sessionId, since),
      onBackgroundStopRequested: (listener) => {
        stopListeners.add(listener)
        return () => stopListeners.delete(listener)
      },
      backgroundDismissedSince: (sessionId, since) => dismissedSince(sessionId, since),
      onBackgroundDismissed: (listener) => {
        dismissListeners.add(listener)
        return () => dismissListeners.delete(listener)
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

  it('records passive background-wait presence and view activity without waking the coordinator while the child task runs', () => {
    const orca = startOrca()
    row = heldRow(TURN_END)
    orca.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 0 })

    const initialPresence = readWorkerPresence(db, dispatchId)
    expect(initialPresence).toMatchObject({
      presence: 'resting',
      fence: `background:${TURN_END}`
    })
    expect(JSON.parse(initialPresence?.report ?? '{}')).toMatchObject({
      reason: 'background-wait',
      backgroundWait: { since: TURN_END, commands: ['./rig/soak.sh 3'], paneKey: PANE }
    })

    const projectedWait = sessionWorkerBackgroundWait(
      {
        stage: {
          worker: 'ready',
          dispatch: 'dispatched',
          detail: 'running',
          activity: 'working',
          backgroundWait: { since: TURN_END, commands: ['./rig/soak.sh 3'] }
        }
      },
      'working',
      null,
      new Map()
    )
    expect(projectedWait).toEqual({
      backgroundWait: { since: TURN_END, commands: ['./rig/soak.sh 3'] }
    })
    expect(
      sessionWorkerAgentState({
        activity: 'working',
        ...projectedWait
      })
    ).toBe('done')

    // Past 20 min and 120 min, and across a restart, a live child task never wakes the coordinator.
    advanceTo(TURN_END + 20 * MINUTE)
    expect(escalations()).toEqual([])

    const restarted = startOrca('incarnation_after_restart')
    restarted.observe({
      kind: 'seeded',
      paneKey: PANE,
      workspace: { worktreeId: 'repo::/w', sshHostId: null },
      phase: 'working',
      at: 2
    })
    restarted.arm(db, dispatchId)
    reconsiderWorkerRest(db, dispatchId, {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: () => {}
    })
    expect(escalations()).toEqual([])

    // An interactive prompt mid-wait still escalates immediately, then returning to the wait stays quiet.
    row = {
      ...heldRow(TURN_END),
      state: 'waiting',
      workingMode: undefined,
      mainAgent: { state: 'waiting', stateStartedAt: TURN_END + 21 * MINUTE }
    }
    observeWorker(
      db,
      { kind: 'local', dispatch: db.getDispatchContextById(dispatchId)! },
      {
        presence: 'at-rest',
        fence: 'prompt:1',
        legacyStopKey: 'prompt:1',
        rest: { from: HANDLE, reason: 'needs-input', lastOutput: undefined }
      },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )
    restarted.observe({
      kind: 'moved',
      paneKey: PANE,
      workspace: { worktreeId: 'repo::/w', sshHostId: null },
      from: 'working',
      to: 'needs-you',
      at: 3,
      transition: null
    })
    expect(readWorkerPresence(db, dispatchId)?.presence).toBe('prompt')
    expect(escalations().map((m) => m.subject)).toEqual(['Worker is waiting on a prompt'])

    row = heldRow(TURN_END)
    restarted.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 5 })
    advanceTo(TURN_END + 120 * MINUTE)
    reconsiderWorkerRest(db, dispatchId, {
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: () => {}
    })
    expect(readWorkerPresence(db, dispatchId)).toMatchObject({
      presence: 'resting',
      fence: `background:${TURN_END}`
    })
    expect(escalations().map((m) => m.subject)).toEqual(['Worker is waiting on a prompt'])
  })

  it('clears the recorded wait across a restart when the row already moved to a new turn', () => {
    row = heldRow(TURN_END)
    startOrca().observe({
      kind: 'observed',
      paneKey: PANE,
      workspace: null,
      phase: 'working',
      at: 0
    })
    row = leadWorkingRow(TURN_END + 10 * MINUTE)
    advanceTo(TURN_END + 90 * MINUTE)
    startOrca('incarnation_after_restart').arm(db, dispatchId)
    expect(readWorkerPresence(db, dispatchId)?.report).toBeNull()
    expect(escalations()).toEqual([])
  })

  it('escalates immediately when the worker process exits during a background wait', () => {
    const orca = startOrca()
    row = heldRow(TURN_END)
    orca.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 0 })
    expect(escalations()).toEqual([])

    observeWorker(
      db,
      { kind: 'local', dispatch: db.getDispatchContextById(dispatchId)! },
      {
        presence: 'gone',
        fence: 'exit:1',
        legacyStopKey: 'exit:1',
        gone: { from: HANDLE, reason: 'exited', cause: 'exit code 137', lastOutput: 'Killed' }
      },
      { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
    )
    expect(readWorkerPresence(db, dispatchId)?.presence).toBe('gone')
    expect(escalations().map((m) => m.subject)).toEqual(['Worker exited without reporting'])
  })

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
    const target = { kind: 'local' as const, dispatch: db.getDispatchContextById(dispatchId)! }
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
      chatDispatch = db.createDispatchContext({
        taskId: db.createTask({ spec: 'watch CI', runId }).id,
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

    const workerMail = (id = chatDispatch) =>
      db.db
        .prepare('SELECT from_handle, body FROM messages WHERE to_handle = ? ORDER BY sequence')
        .all(`dispatch:${id}`)
        .map((m) => ({ from: String(m.from_handle), body: String(m.body) }))

    it('wakes a Codex worker once through its own Dispatch, naming the command', () => {
      endWait('codex')
      expect(workerMail()).toEqual([
        { from: BACKGROUND_WAKE_SENDER, body: expect.stringContaining('gh pr checks 1 --watch') }
      ])
    })

    it('derives self-waking chat agents from runtime definitions, covering reactive ACP agents and Grok', () => {
      const reactiveAcpAgents = ACP_LAUNCH_SPECS.filter((spec) => spec.dialect.reactiveWakeups).map(
        (spec) => spec.agent
      )
      expect(reactiveAcpAgents).toEqual(
        expect.arrayContaining(['antigravity', 'qwen-code', 'codebuddy'])
      )
      for (const agent of [...reactiveAcpAgents, 'grok']) {
        expect(chatBackgroundExitWake(agent)).toBe('fallback')
      }
      expect(chatBackgroundExitWake('claude')).toBe('guaranteed')
      expect(chatBackgroundExitWake('codex')).toBe('none')
      expect(chatBackgroundExitWake('pi')).toBe('none')
      expect(chatBackgroundExitWake('opencode')).toBe('fallback')
    })

    it('lets a reactive ACP chat worker take its own turn without sending a second Orca wake', () => {
      const orca = endWait('antigravity')
      expect(workerMail()).toEqual([])
      expect(
        chatWaitsOnBackground(
          { getStatusSnapshotForPane: () => (row ? [row] : []) },
          SESSION,
          (p) => orca.hasPendingFallback(p)
        )
      ).toBe(true)

      // The agent starts its own reactive turn within the fallback window.
      row = {
        ...chatRow('working', 'antigravity'),
        workingMode: undefined,
        backgroundCommands: undefined,
        mainAgent: { state: 'working', stateStartedAt: TURN_END + 2_000 }
      }
      orca.observe({
        kind: 'moved',
        paneKey: CHAT_PANE,
        workspace: { worktreeId: 'repo::/w', sshHostId: null },
        from: 'done',
        to: 'working',
        at: 3,
        transition: null
      })

      expect(orca.hasPendingFallback(CHAT_PANE)).toBe(false)
      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    it('clears the pending fallback when a short self-wake publishes only its newer done turn', () => {
      const orca = endWait('antigravity')
      expect(orca.hasPendingFallback(CHAT_PANE)).toBe(true)

      // The agent woke and finished quickly, so only a newer done row is observed without working.
      row = {
        ...chatRow('done', 'antigravity'),
        mainAgent: { state: 'done', outcome: 'success', stateStartedAt: TURN_END + 500 }
      }
      orca.observe({
        kind: 'observed',
        paneKey: CHAT_PANE,
        workspace: null,
        phase: 'done',
        at: 3
      })

      expect(orca.hasPendingFallback(CHAT_PANE)).toBe(false)
      expect(
        chatWaitsOnBackground(
          { getStatusSnapshotForPane: () => (row ? [row] : []) },
          SESSION,
          (p) => orca.hasPendingFallback(p)
        )
      ).toBe(false)
      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])

      // A cold restart after the cancelled fallback also sees no persisted fallbackPending.
      row = null
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      advanceTo(TURN_END + 2 * SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    it('falls back to waking a self-waking chat worker once if its own wake never starts', () => {
      endWait('antigravity')
      expect(workerMail()).toEqual([])

      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS - 1)
      expect(workerMail()).toEqual([])

      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS)
      expect(workerMail()).toEqual([
        { from: BACKGROUND_WAKE_SENDER, body: expect.stringContaining('gh pr checks 1 --watch') }
      ])
    })

    it('re-arms the bounded fallback across restart and wakes once if still idle', () => {
      endWait('antigravity')
      expect(workerMail()).toEqual([])

      // Orca restarts while the chat is still idle on the same turn end; arm() re-arms the timer.
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      expect(workerMail()).toEqual([])

      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS)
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

    it('wakes an idle-stopped background fallback chat across restart even when no status row is seeded', () => {
      endWait('antigravity')
      expect(workerMail()).toEqual([])

      row = null
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      expect(workerMail()).toEqual([])

      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS)
      expect(workerMail()).toEqual([
        { from: BACKGROUND_WAKE_SENDER, body: expect.stringContaining('gh pr checks 1 --watch') }
      ])
    })

    it('does not wake an interrupted background task on restart even when a done row is seeded', () => {
      const orca = startOrca()
      row = chatRow('working', 'codex')
      orca.observe({
        kind: 'observed',
        paneKey: CHAT_PANE,
        workspace: null,
        phase: 'working',
        at: 0
      })

      // Orca quit interrupted the task; on restart the saved row shows the old done lead without fallbackPending.
      row = chatRow('done', 'codex')
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      expect(workerMail()).toEqual([])
    })

    it('does not wake a still-running background task on restart when no status row is seeded yet', () => {
      const orca = startOrca()
      row = chatRow('working', 'antigravity')
      orca.observe({
        kind: 'observed',
        paneKey: CHAT_PANE,
        workspace: null,
        phase: 'working',
        at: 0
      })

      // Restart before the task ends (kept agent not yet reattached, so no row is seeded).
      row = null
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      advanceTo(TURN_END + 2 * SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    it('does not wake a worker explicitly asked to stop via fallback timer or restart recovery', () => {
      endWait('antigravity')
      expect(workerMail()).toEqual([])

      db.db
        .prepare("INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'stopping')")
        .run(chatDispatch)
      db.markWorkerStopUnknown(chatDispatch, 'stop unproven')
      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])

      row = null
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      advanceTo(TURN_END + 2 * SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    it('does not wake a user-stopped background task after a restart before the finish report fires', () => {
      stopRequestedSince = (sessionId, since) => sessionId === SESSION && since === TURN_END
      endWait('antigravity')
      expect(workerMail()).toEqual([])

      // In-memory stop suppression resets on restart, but the settled wait prevents a wake.
      stopRequestedSince = () => false
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      advanceTo(TURN_END + 2 * SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    it('durably settles a pending fallback when a delayed Stop arrives during the fallback window', () => {
      const orca = endWait('antigravity')
      expect(orca.hasPendingFallback(CHAT_PANE)).toBe(true)

      stopRequestedSince = (sessionId, since) => sessionId === SESSION && since === TURN_END
      for (const listener of stopListeners) {
        listener(SESSION)
      }
      expect(orca.hasPendingFallback(CHAT_PANE)).toBe(false)

      // Restart forgets in-memory stop suppression, but the settled fallback prevents a wake.
      stopRequestedSince = () => false
      const restarted = startOrca('incarnation_after_restart')
      restarted.arm(db, chatDispatch)
      advanceTo(TURN_END + 2 * SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    it('leaves a Claude worker to wake itself even when its turn takes longer than the fallback bound', () => {
      endWait('claude')
      expect(workerMail()).toEqual([])

      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    it('does not fallback-wake a self-waking worker whose background task a person stopped', () => {
      stopRequestedSince = (sessionId, since) => sessionId === SESSION && since === TURN_END
      endWait('antigravity')
      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    it('adds nothing when mail already waiting will wake the worker', () => {
      db.insertMessage({
        from: 'orca-bg-wake',
        to: `dispatch:${chatDispatch}`,
        subject: 'WAKE',
        runId
      })
      endWait('codex')
      expect(workerMail().map((m) => m.from)).toEqual(['orca-bg-wake'])
    })

    it('does not wake a worker whose background task a person stopped', () => {
      stopRequestedSince = (sessionId, since) => sessionId === SESSION && since === TURN_END
      endWait('codex')
      expect(workerMail()).toEqual([])
    })

    it('does not wake a worker whose turn was stopped', () => {
      endWait('codex', chatRow('done', 'codex', 'cancellation'))
      expect(workerMail()).toEqual([])
    })

    it('does not send continuation mail when completion arrives while a scoped Stop is queued', () => {
      const queuedSession = '44444444-4444-4444-8444-444444444444'
      if (!isOrcaSessionId(queuedSession)) {
        throw new Error('test session id must be an Orca session id')
      }
      const queuedPane = chatPaneKey(queuedSession)
      const queuedDispatch = db.createDispatchContext({
        taskId: db.createTask({ spec: 'watch queued stop', runId }).id,
        assigneeHandle: formatOrcaSessionAddress(queuedSession),
        creator: { kind: 'system' },
        maxDepth: Number.MAX_SAFE_INTEGER
      }).id
      const queuedRow = (state: 'working' | 'done'): AgentStatusIpcPayload => ({
        ...chatRow(state, 'codex'),
        paneKey: queuedPane,
        tabId: structuredAgentSessionTabId(queuedSession)
      })
      stopRequestedSince = backgroundStopRequestedSince
      const unsub = onBackgroundStopRequested((sessionId) => {
        for (const listener of stopListeners) {
          listener(sessionId)
        }
      })
      try {
        const orca = startOrca()
        row = queuedRow('working')
        orca.observe({
          kind: 'observed',
          paneKey: queuedPane,
          workspace: null,
          phase: 'working',
          at: 0
        })

        // Queue a scoped Stop behind blocked session work; the mutation never runs yet.
        void cancelStructuredAgentSessionTurn(
          {
            deps: {},
            serialize: () => new Promise(() => {})
          } as never,
          { callerKey: 'user' } as never,
          {
            envelope: {
              sessionId: queuedSession,
              clientOperationId: 'op-queued-stop',
              expectedRuntimeFence: null,
              payloadFingerprint: 'fp'
            },
            scope: 'background-tasks'
          }
        )

        row = queuedRow('done')
        orca.observe({
          kind: 'moved',
          paneKey: queuedPane,
          workspace: { worktreeId: 'repo::/w', sshHostId: null },
          from: 'working',
          to: 'done',
          at: 1,
          transition: null
        })
        expect(workerMail(queuedDispatch)).toEqual([])
      } finally {
        unsub()
      }
    })

    it('does not send exit-specific mail or persist a fallback when the last task is manually dismissed', () => {
      for (const agent of ['codex', 'opencode'] as const) {
        dismissedSince = (sessionId, since) => sessionId === SESSION && since <= TURN_END
        const orca = endWait(agent)
        expect(orca.hasPendingFallback(CHAT_PANE)).toBe(false)
        advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS + 5_000)
        expect(workerMail()).toEqual([])
      }
      // Restart must not wake it either, since fallbackPending was never persisted.
      dismissedSince = () => false
      row = null
      const restarted = startOrca('incarnation_after_dismiss')
      restarted.arm(db, chatDispatch)
      advanceTo(TURN_END + 2 * SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])
    })

    it('cancels a pending fallback durably when a delayed dismissal commits, without suppressing a later turn', () => {
      const orca = endWait('opencode')
      expect(orca.hasPendingFallback(CHAT_PANE)).toBe(true)

      const dismissOnlySession = '33333333-3333-4333-8333-333333333333'
      noteBackgroundDismissed(dismissOnlySession, TURN_END)
      expect(backgroundStopRequestedSince(dismissOnlySession, 0)).toBe(false)

      dismissedSince = (sessionId, since) => sessionId === SESSION && TURN_END >= since
      for (const listener of dismissListeners) {
        listener(SESSION)
      }
      expect(orca.hasPendingFallback(CHAT_PANE)).toBe(false)

      advanceTo(TURN_END + SELF_WAKE_FALLBACK_MS + 5_000)
      expect(workerMail()).toEqual([])

      // A later turn's task ending after the earlier dismissal is still woken normally.
      const laterTurnEnd = TURN_END + SELF_WAKE_FALLBACK_MS + 10_000
      row = {
        ...chatRow('working', 'codex'),
        mainAgent: { state: 'done', outcome: 'success', stateStartedAt: laterTurnEnd }
      }
      orca.observe({
        kind: 'observed',
        paneKey: CHAT_PANE,
        workspace: null,
        phase: 'working',
        at: 2
      })
      row = {
        ...chatRow('done', 'codex'),
        mainAgent: { state: 'done', outcome: 'success', stateStartedAt: laterTurnEnd }
      }
      orca.observe({
        kind: 'moved',
        paneKey: CHAT_PANE,
        workspace: { worktreeId: 'repo::/w', sshHostId: null },
        from: 'working',
        to: 'done',
        at: 3,
        transition: null
      })
      expect(workerMail()).toEqual([
        { from: BACKGROUND_WAKE_SENDER, body: expect.stringContaining('gh pr checks 1 --watch') }
      ])
    })
  })
})
