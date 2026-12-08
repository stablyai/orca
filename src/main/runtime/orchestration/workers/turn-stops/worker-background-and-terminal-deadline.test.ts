import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { publishSystemResume, publishSystemSuspend } from '../../../../power/system-power-lifecycle'
import {
  createTerminalWaitState,
  prepareTerminalCommandWait,
  readRawToolInfo,
  updateTerminalWaitTools
} from '../../../../agent-hooks/server/server-model-wait-command'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { observeWorker } from './worker-presence-report'
import { WorkerBackgroundWaits } from './worker-background-waits'
import { SilenceSleepTracker } from './worker-command-deadline-policy'
import { RuntimeTerminalWorkerModelWait } from '../../../terminal/lifecycle/terminal-worker-model-wait'
import type { WorkerWakeabilityCheck } from './worker-wake-delivery'

const HANDLE = 'term_worker'
const PANE = 'tab_worker:33333333-3333-4333-8333-333333333333'
const T0 = 1_700_000_000_000
const MINUTE = 60_000

type Timer = { at: number; run: () => void; cancelled: boolean }

function heldRow(
  since: number,
  commands = ['./rig/soak.sh 3'],
  lastAssistantMessage?: string,
  paneKey = PANE
): AgentStatusIpcPayload {
  return {
    paneKey,
    tabId: paneKey.split(':')[0]!,
    worktreeId: 'repo::/w',
    connectionId: null,
    receivedAt: since,
    stateStartedAt: since - MINUTE,
    state: 'working',
    workingMode: 'monitoring',
    prompt: '',
    agentType: 'claude',
    backgroundCommands: commands,
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: since },
    ...(lastAssistantMessage ? { lastAssistantMessage } : {})
  }
}

describe('ended-turn background-wait and terminal command deadlines', () => {
  let db: OrchestrationDb
  let runId: string
  let dispatchId: string
  let now: number
  let timers: Timer[]
  let row: AgentStatusIpcPayload | null

  beforeEach(() => {
    now = T0
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(T0)
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'bg',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_c:33333333-3333-4333-8333-333333333333'
    })
    runId = run.id
    const task = db.createTask({ spec: 'run soak', runId })
    dispatchId = createRootDispatch(db, task.id, HANDLE, PANE).id
    timers = []
    row = null
  })

  afterEach(() => {
    db.close()
    vi.useRealTimers()
  })

  function startOrca(incarnation = 'inc_1', checkWorkerWakeability?: WorkerWakeabilityCheck) {
    return new WorkerBackgroundWaits({
      getDb: () => db,
      isWaitingForMail: () => false,
      notify: () => {},
      readHookRow: () => row,
      getHandle: () => HANDLE,
      getProcessIncarnation: () => incarnation,
      checkWorkerWakeability,
      setTimer: (run, delayMs) => {
        const timer: Timer = { at: now + delayMs, run, cancelled: false }
        timers.push(timer)
        return { cancel: () => (timer.cancelled = true) }
      }
    })
  }

  function advanceTo(at: number) {
    now = at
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

  const workerWakes = () =>
    db.db
      .prepare(
        'SELECT subject, body FROM messages WHERE to_handle = ? AND from_handle = ? ORDER BY rowid'
      )
      .all(`dispatch:${dispatchId}`, BACKGROUND_WAKE_SENDER)
      .map((m) => ({ subject: String(m.subject), body: String(m.body) }))

  const leadEscalations = () =>
    db.db
      .prepare(
        "SELECT subject, body, priority FROM messages WHERE to_handle = ? AND type = 'escalation' ORDER BY rowid"
      )
      .all(`run:${runId}`)
      .map((m) => ({
        subject: String(m.subject),
        body: String(m.body),
        priority: String(m.priority)
      }))

  it('does not double-wake when an ended-turn background wait ends before or at the deadline', async () => {
    let resolveProbe!: (reason: null) => void
    const orca = startOrca('inc_1', () => new Promise<null>((resolve) => (resolveProbe = resolve)))
    row = heldRow(T0)
    orca.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 0 })

    // Deadline fires at 55m, wakeability check is in flight, command ends right then -> no deadline wake.
    advanceTo(T0 + 55 * MINUTE)
    row = {
      ...heldRow(T0 + 55 * MINUTE),
      state: 'done',
      workingMode: undefined,
      backgroundCommands: undefined
    }
    orca.observe({
      kind: 'moved',
      paneKey: PANE,
      workspace: { worktreeId: 'repo::/w', sshHostId: null },
      from: 'working',
      to: 'done',
      at: 1,
      transition: null
    })
    resolveProbe(null)
    await Promise.resolve()
    // Command ended while wakeability was in flight -> no deadline wake (and no double wake).
    expect(workerWakes()).toEqual([])
    orca.dispose()
  })

  it('keeps elapsed time across Orca restart mid-wait and across a check-in turn (originSince)', () => {
    const orca1 = startOrca('inc_1')
    row = heldRow(
      T0,
      ['./rig/soak.sh 3'],
      'last words token=ghp_secret12345678901234567890123456789012'
    )
    orca1.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 0 })
    orca1.dispose()
    timers = []

    // Orca restarts 40 min into the wait -> re-arms for remaining 15 min.
    advanceTo(T0 + 40 * MINUTE)
    const orca2 = startOrca('inc_2')
    orca2.arm(db, dispatchId)
    advanceTo(T0 + 55 * MINUTE - 1)
    expect(workerWakes()).toEqual([])
    advanceTo(T0 + 55 * MINUTE)
    expect(workerWakes()).toHaveLength(1)
    expect(workerWakes()[0]!.body).toContain('`./rig/soak.sh 3` reached 55 min.')
    expect(leadEscalations()).toEqual([])

    // Worker opens a brief check-in turn and ends its turn while the same command still runs.
    advanceTo(T0 + 56 * MINUTE)
    row = {
      ...heldRow(T0 + 56 * MINUTE),
      workingMode: undefined,
      backgroundCommands: undefined,
      mainAgent: { state: 'working', stateStartedAt: T0 + 56 * MINUTE }
    }
    orca2.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 2 })
    advanceTo(T0 + 57 * MINUTE)
    row = heldRow(T0 + 57 * MINUTE, ['./rig/soak.sh 3'])
    orca2.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 3 })

    // Restart again 20 min after 1st wake; 2nd deadline fires at T0 + 110m (55m after 1st wake).
    orca2.dispose()
    timers = []
    advanceTo(T0 + 75 * MINUTE)
    const orca3 = startOrca('inc_3')
    orca3.arm(db, dispatchId)
    advanceTo(T0 + 110 * MINUTE - 1)
    expect(workerWakes()).toHaveLength(1)
    expect(leadEscalations()).toEqual([])
    advanceTo(T0 + 110 * MINUTE)
    expect(workerWakes()).toHaveLength(2)
    expect(leadEscalations()).toHaveLength(1)
    expect(leadEscalations()[0]!.priority).toBe('high')
    expect(leadEscalations()[0]!.subject).toBe(
      'Worker command wait reached its deadline a second time'
    )
    expect(leadEscalations()[0]!.body).toContain('`./rig/soak.sh 3`')
    expect(leadEscalations()[0]!.body).not.toContain('ghp_secret')
    orca3.dispose()
  })

  it('excludes Mac sleep for ended-turn background waits and relays legacy paired-server attachments', () => {
    const orca = startOrca('inc_1')
    row = heldRow(T0)
    orca.observe({ kind: 'observed', paneKey: PANE, workspace: null, phase: 'working', at: 0 })
    advanceTo(T0 + 30 * MINUTE)
    publishSystemSuspend()
    advanceTo(T0 + 90 * MINUTE)
    expect(workerWakes()).toEqual([])
    publishSystemResume()
    advanceTo(T0 + 115 * MINUTE - 1)
    expect(workerWakes()).toEqual([])
    advanceTo(T0 + 115 * MINUTE)
    expect(workerWakes()).toHaveLength(1)
    orca.dispose()

    // Legacy paired-server attachment relays unwakeable escalation once right away at 1st deadline.
    const remotePane = 'tab_remote:44444444-4444-4444-8444-444444444444'
    const remoteDb = new OrchestrationDb(':memory:')
    remoteDb.createRemoteDispatchAttachment({
      dispatchId: 'ctx_remote_1',
      taskId: 'task_remote_1',
      homePeerFingerprint: 'host_home',
      protocolVersion: 99,
      runtimeEpoch: 'epoch_1',
      mutationReceipt: {
        callerFingerprint: 'host_home',
        requestId: 'req_1',
        method: 'attach',
        payloadHash: 'hash_1'
      }
    })
    remoteDb.prepareRemoteAttachmentAuthority({
      dispatchId: 'ctx_remote_1',
      paneKey: remotePane,
      terminalHandle: 'term_remote',
      processIncarnation: 'inc_remote',
      worktreeId: 'repo::/w',
      effects: [],
      setupState: 'not_applicable'
    })
    remoteDb.recordRemoteAttachmentStage({
      dispatchId: 'ctx_remote_1',
      stage: 'ready',
      state: 'ready'
    })
    observeWorker(
      remoteDb,
      { kind: 'remote', attachment: { dispatch_id: 'ctx_remote_1', task_id: 'task_remote_1' } },
      {
        presence: 'at-rest',
        fence: `background:${T0}`,
        legacyStopKey: `background:${T0}`,
        rest: {
          from: 'term_remote',
          reason: 'background-wait',
          lastOutput: undefined,
          backgroundWait: { since: T0, commands: ['./remote-soak.sh'], paneKey: remotePane }
        }
      },
      { getDb: () => remoteDb, isWaitingForMail: () => false, notify: () => {} }
    )
    const remoteTimers: Timer[] = []
    const remoteRow = heldRow(T0, ['./remote-soak.sh'], undefined, remotePane)
    const remoteOrca = new WorkerBackgroundWaits({
      getDb: () => remoteDb,
      isWaitingForMail: () => false,
      notify: () => {},
      readHookRow: () => remoteRow,
      getHandle: () => 'term_remote',
      getProcessIncarnation: () => 'inc_remote',
      setTimer: (run, delayMs) => {
        const timer: Timer = { at: now + delayMs, run, cancelled: false }
        remoteTimers.push(timer)
        return { cancel: () => (timer.cancelled = true) }
      }
    })
    now = T0
    vi.setSystemTime(T0)
    remoteOrca.observe({
      kind: 'observed',
      paneKey: remotePane,
      workspace: null,
      phase: 'working',
      at: 0
    })
    now = T0 + 55 * MINUTE
    vi.setSystemTime(now)
    for (const t of remoteTimers.splice(0)) {
      if (!t.cancelled && t.at <= now) {
        t.run()
      }
    }
    const relayed = remoteDb.db
      .prepare('SELECT kind, payload FROM federation_relay_items WHERE dispatch_id = ?')
      .all('ctx_remote_1')
    expect(relayed).toHaveLength(1)
    expect(String(relayed[0]!.payload)).toContain('legacy paired-server attachment')
    remoteOrca.dispose()
    remoteDb.close()
  })

  it('fires Terminal Claude foreground command deadlines with custom timeouts and Mac sleep excluded', async () => {
    const sleepTracker = new SilenceSleepTracker(
      () => now,
      () => {}
    )
    sleepTracker.activate()
    const batchingPanes = new Set<string>([PANE])
    const state = createTerminalWaitState(PANE, T0, 0)
    const toolInfo = readRawToolInfo({
      tool_name: 'Bash',
      tool_input: { command: 'pytest --timeout 10m tests/', timeout: 300_000 }
    })
    expect(toolInfo).toEqual({ label: 'pytest --timeout 10m tests/', timeoutMs: 300_000 })
    updateTerminalWaitTools(
      state,
      batchingPanes,
      'PreToolUse',
      T0,
      { toolUseId: 't1', toolName: 'Bash' },
      toolInfo
    )

    // Sleep 20 min after 2 min awake -> remaining is still 3 min!
    now = T0 + 2 * MINUTE
    publishSystemSuspend()
    now = T0 + 22 * MINUTE
    publishSystemResume()
    expect(prepareTerminalCommandWait(state, now, sleepTracker)).toEqual({
      kind: 'wait',
      remainingMs: 3 * MINUTE
    })

    // Reach 5 min awake -> 1st deadline fires through RuntimeTerminalWorkerModelWait -> wakes worker!
    now = T0 + 25 * MINUTE
    vi.setSystemTime(now)
    const prepared1 = prepareTerminalCommandWait(state, now, sleepTracker)
    expect(prepared1.kind).toBe('fire')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test observer sets only fields read by observeWorkerModelWait.
    const terminalWait = Object.assign(Object.create(RuntimeTerminalWorkerModelWait.prototype), {
      _orchestrationDb: db,
      workerTurnStopReportDeps: {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: () => {}
      },
      getTerminalHandleForPaneKey: (paneKey: string) => (paneKey === PANE ? HANDLE : null),
      resolveLeafForHandle: (handle: string) => (handle === HANDLE ? { ptyId: 'pty-1' } : null),
      readLiveTerminalLogicalScreenLines: () => []
    }) as RuntimeTerminalWorkerModelWait
    if (prepared1.kind === 'fire') {
      await terminalWait.observeWorkerModelWait(PANE, {
        since: T0,
        turnKey: state.turnKey,
        toolMaybeOpen: true,
        stillWaiting: () => true,
        toolSeenRunning: () => {},
        firstTranscriptLook: () => false,
        commandWait: prepared1.wait
      })
    }
    expect(workerWakes()).toHaveLength(1)
    expect(workerWakes()[0]!.body).toContain('reached 5 min.')
    expect(leadEscalations()).toEqual([])

    // 5 more min awake -> 2nd deadline wakes worker again AND escalates once to lead!
    now = T0 + 30 * MINUTE
    vi.setSystemTime(now)
    const prepared2 = prepareTerminalCommandWait(state, now, sleepTracker)
    expect(prepared2.kind).toBe('fire')
    if (prepared2.kind === 'fire') {
      await terminalWait.observeWorkerModelWait(PANE, {
        since: T0,
        turnKey: state.turnKey,
        toolMaybeOpen: true,
        stillWaiting: () => true,
        toolSeenRunning: () => {},
        firstTranscriptLook: () => false,
        commandWait: prepared2.wait
      })
    }
    expect(workerWakes()).toHaveLength(2)
    expect(leadEscalations()).toHaveLength(1)
    expect(leadEscalations()[0]!.subject).toBe(
      'Worker command wait reached its deadline a second time'
    )
    sleepTracker.deactivate()
  })
})
