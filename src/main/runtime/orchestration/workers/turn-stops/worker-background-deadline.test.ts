import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import type { ChatBackgroundTaskMeta } from './chat-model-wait-journal'
import { WorkerBackgroundWaits } from './worker-background-waits'
import type { WorkerWakeabilityCheck } from './worker-wake-delivery'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const SESSION = testOrcaSessionId('55555555-5555-4555-8555-555555555555')
const CHAT_PANE = chatPaneKey(SESSION)

type Scheduled = { at: number; run: () => void; cancelled: boolean }

describe('ended-turn WorkerBackgroundWaits deadlines', () => {
  let db: OrchestrationDb
  let runId: string
  let dispatchId: string
  let nowMs: number
  let timers: Scheduled[]
  let row: AgentStatusIpcPayload | null
  let journalTasks: ChatBackgroundTaskMeta[]
  let readJournalTasks: (() => Promise<ChatBackgroundTaskMeta[]>) | undefined
  let checkWakeability: WorkerWakeabilityCheck | undefined

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'ended-turn deadlines',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
    })
    runId = run.id
    dispatchId = db.createDispatchContext({
      taskId: db.createTask({ spec: 'watch CI', runId }).id,
      assigneeHandle: formatOrcaSessionAddress(SESSION),
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
    nowMs = 1_700_000_000_000
    timers = []
    row = null
    journalTasks = []
    readJournalTasks = undefined
    checkWakeability = undefined
  })

  afterEach(() => {
    db.close()
  })

  function startOrca() {
    return new WorkerBackgroundWaits(
      {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: () => {},
        readHookRow: (paneKey) => (paneKey === CHAT_PANE ? row : null),
        getHandle: () => null,
        getProcessIncarnation: () => 'inc-1',
        checkWorkerWakeability: checkWakeability,
        readChatBackgroundTasks: async () => (readJournalTasks ? readJournalTasks() : journalTasks),
        setTimer: (run, delayMs) => {
          const timer: Scheduled = { at: nowMs + delayMs, run, cancelled: false }
          timers.push(timer)
          return {
            cancel: () => {
              timer.cancelled = true
            }
          }
        }
      },
      () => nowMs
    )
  }

  async function flushMicrotasks() {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve()
    }
  }

  async function advanceTo(targetMs: number) {
    while (true) {
      await flushMicrotasks()
      const next = timers
        .filter((timer) => !timer.cancelled && timer.at <= targetMs)
        .sort((a, b) => a.at - b.at)[0]
      if (!next) {
        nowMs = Math.max(nowMs, targetMs)
        await flushMicrotasks()
        return
      }
      next.cancelled = true
      nowMs = Math.max(nowMs, next.at)
      next.run()
      await flushMicrotasks()
    }
  }

  function waitRow(since: number, commands: string[], agentType = 'claude'): AgentStatusIpcPayload {
    return {
      paneKey: CHAT_PANE,
      tabId: structuredAgentSessionTabId(SESSION),
      worktreeId: 'repo::/w',
      connectionId: null,
      structuredHost: 'owned',
      prompt: '',
      state: 'working',
      workingMode: 'monitoring',
      agentType,
      backgroundCommands: commands,
      mainAgent: { state: 'done', outcome: 'success', stateStartedAt: since },
      receivedAt: since,
      stateStartedAt: since
    }
  }

  const workerMail = () =>
    db.db
      .prepare('SELECT from_handle, subject, body FROM messages WHERE to_handle = ? ORDER BY rowid')
      .all(`dispatch:${dispatchId}`)
      .map((r) => ({
        from: String(r.from_handle),
        subject: String(r.subject),
        body: String(r.body)
      }))

  const leadMail = () =>
    db.db
      .prepare(
        "SELECT subject, body FROM messages WHERE to_handle = ? AND type = 'escalation' ORDER BY rowid"
      )
      .all(`run:${runId}`)
      .map((r) => ({ subject: String(r.subject), body: String(r.body) }))

  it('wakes the worker at 55 min, survives restart, and repeats every 55 min with zero lead notes', async () => {
    const orca = startOrca()
    const t0 = nowMs
    row = waitRow(t0, ['./soak.sh'])
    orca.observe({
      kind: 'observed',
      paneKey: CHAT_PANE,
      workspace: null,
      phase: 'working',
      at: t0
    })

    // Restart at 30 min: arm() restores the stored wait and wakes at remaining 25 min.
    await advanceTo(t0 + 30 * MINUTE)
    expect(workerMail()).toEqual([])
    timers = []
    const restarted1 = startOrca()
    restarted1.arm(db, dispatchId)

    await advanceTo(t0 + 54 * MINUTE)
    expect(workerMail()).toEqual([])
    await advanceTo(t0 + 55 * MINUTE)
    expect(workerMail()).toEqual([
      expect.objectContaining({
        from: BACKGROUND_WAKE_SENDER,
        subject: 'Command wait reached 55 min'
      })
    ])
    expect(leadMail()).toEqual([])

    // Restart at 80 min while still waiting: does NOT double-send 1st wake; repeats at 110 min.
    await advanceTo(t0 + 80 * MINUTE)
    timers = []
    const restarted2 = startOrca()
    restarted2.arm(db, dispatchId)
    await advanceTo(t0 + 109 * MINUTE)
    expect(workerMail()).toHaveLength(1)

    await advanceTo(t0 + 110 * MINUTE)
    expect(workerMail()).toHaveLength(2)
    expect(leadMail()).toEqual([])
  })

  it('gives a fresh 55-min wait with no instant wake when the same command is re-run hours later', async () => {
    const orca = startOrca()
    const t0 = nowMs
    row = waitRow(t0, ['gh pr checks 123 --watch'])
    orca.observe({
      kind: 'observed',
      paneKey: CHAT_PANE,
      workspace: null,
      phase: 'working',
      at: t0
    })

    // Wait hits 55 min -> 1st wake.
    await advanceTo(t0 + 55 * MINUTE)
    expect(workerMail()).toHaveLength(1)

    // Worker takes a 3-hour wake turn, then runs the same command again.
    await advanceTo(t0 + 56 * MINUTE)
    row = {
      ...waitRow(t0, []),
      workingMode: undefined,
      backgroundCommands: undefined,
      mainAgent: { state: 'working', stateStartedAt: nowMs }
    }
    orca.observe({
      kind: 'observed',
      paneKey: CHAT_PANE,
      workspace: null,
      phase: 'working',
      at: nowMs
    })

    await advanceTo(t0 + 56 * MINUTE + 3 * HOUR)
    const t2 = nowMs
    row = waitRow(t2, ['gh pr checks 123 --watch'])
    orca.observe({
      kind: 'observed',
      paneKey: CHAT_PANE,
      workspace: null,
      phase: 'working',
      at: t2
    })
    await flushMicrotasks()

    expect(workerMail()).toHaveLength(1)
    expect(leadMail()).toEqual([])

    await advanceTo(t2 + 54 * MINUTE)
    expect(workerMail()).toHaveLength(1)
    await advanceTo(t2 + 55 * MINUTE)
    expect(workerMail()).toHaveLength(2)
    expect(leadMail()).toEqual([])
  })

  it('never triggers for dev servers on Claude or Codex or for Antigravity IsDaemon background tasks', async () => {
    const claude = startOrca()
    const t0 = nowMs
    row = waitRow(t0, ['pnpm dev'], 'claude')
    claude.observe({
      kind: 'observed',
      paneKey: CHAT_PANE,
      workspace: null,
      phase: 'working',
      at: t0
    })
    await advanceTo(t0 + 2 * HOUR)
    expect(workerMail()).toEqual([])
    expect(leadMail()).toEqual([])

    const codex = startOrca()
    const t1 = nowMs
    row = waitRow(t1, ['npm run dev'], 'codex')
    codex.observe({
      kind: 'observed',
      paneKey: CHAT_PANE,
      workspace: null,
      phase: 'working',
      at: t1
    })
    await advanceTo(t1 + 2 * HOUR)
    expect(workerMail()).toEqual([])

    const agy = startOrca()
    const t2 = nowMs
    journalTasks = [{ command: 'node custom-server.mjs', isDaemon: true }]
    row = waitRow(t2, ['node custom-server.mjs'], 'antigravity')
    agy.observe({ kind: 'observed', paneKey: CHAT_PANE, workspace: null, phase: 'working', at: t2 })
    await advanceTo(t2 + 2 * HOUR)
    expect(workerMail()).toEqual([])
    expect(leadMail()).toEqual([])
  })

  it('never wakes an Antigravity daemon after a restart past 55 min even when the journal read is slow (B1)', async () => {
    const orca = startOrca()
    const t0 = nowMs
    journalTasks = [{ command: 'node custom-server.mjs', isDaemon: true }]
    row = waitRow(t0, ['node custom-server.mjs'], 'antigravity')
    orca.observe({
      kind: 'observed',
      paneKey: CHAT_PANE,
      workspace: null,
      phase: 'working',
      at: t0
    })
    await flushMicrotasks()

    // Restart at 60 min with a deferred journal read that resolves after timers tick.
    await advanceTo(t0 + 60 * MINUTE)
    timers = []
    const gate = Promise.withResolvers<ChatBackgroundTaskMeta[]>()
    readJournalTasks = () => gate.promise
    const restarted = startOrca()
    restarted.arm(db, dispatchId)

    // Advancing time while journal read is still pending must NOT fire a 0-ms wake.
    await advanceTo(t0 + 61 * MINUTE)
    expect(workerMail()).toEqual([])
    expect(leadMail()).toEqual([])

    // Journal resolves isDaemon: true -> wait is cleared and never wakes later either.
    gate.resolve([{ command: 'node custom-server.mjs', isDaemon: true }])
    await advanceTo(t0 + 180 * MINUTE)
    expect(workerMail()).toEqual([])
    expect(leadMail()).toEqual([])
  })

  it('tells the lead once if the worker cannot be woken at its ended-turn deadline', async () => {
    checkWakeability = async () => 'closed-chat'
    const orca = startOrca()
    const t0 = nowMs
    row = waitRow(t0, ['./soak.sh'])
    orca.observe({
      kind: 'observed',
      paneKey: CHAT_PANE,
      workspace: null,
      phase: 'working',
      at: t0
    })

    await advanceTo(t0 + 55 * MINUTE)
    expect(workerMail()).toEqual([])
    expect(leadMail()).toHaveLength(1)
    expect(leadMail()[0]!.body).toContain('its chat was closed')

    await advanceTo(t0 + 120 * MINUTE)
    expect(leadMail()).toHaveLength(1)
  })
})
