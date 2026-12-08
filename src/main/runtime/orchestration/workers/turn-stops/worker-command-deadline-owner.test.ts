import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { publishSystemResume, publishSystemSuspend } from '../../../../power/system-power-lifecycle'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { evaluateCommandDeadline } from './worker-command-deadline-owner'
import {
  SilenceSleepTracker,
  WORKER_COMMAND_WAIT_MS,
  WORKER_MODEL_WAIT_MS,
  classifyWorkerWait,
  openTurnBackgroundCommandBlocksWorker,
  resolveCommandTimeoutMs
} from './worker-command-deadline-policy'
import type { WorkerTurnStopDispatch } from './worker-turn-stop-report'

const T0 = 1_700_000_000_000
const MINUTE = 60_000

describe('command deadline policy and shared owner', () => {
  let db: OrchestrationDb
  let runId: string
  let dispatchId: string
  let target: WorkerTurnStopDispatch
  let notified: [string, string][]

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'ship',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
    })
    runId = run.id
    const task = db.createTask({ spec: 'run soak', runId })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    dispatchId = dispatch.id
    target = { kind: 'local', dispatch }
    notified = []
  })

  afterEach(() => {
    db.close()
  })

  const workerWakes = () =>
    db.db
      .prepare(
        'SELECT id, subject, body, payload FROM messages WHERE to_handle = ? AND from_handle = ? ORDER BY rowid'
      )
      .all(`dispatch:${dispatchId}`, BACKGROUND_WAKE_SENDER)
      .map((row) => ({
        id: String(row.id),
        subject: String(row.subject),
        body: String(row.body),
        payload: row.payload === null ? null : String(row.payload)
      }))

  const leadEscalations = () =>
    db.db
      .prepare(
        "SELECT id, subject, body, priority FROM messages WHERE to_handle = ? AND type = 'escalation' ORDER BY rowid"
      )
      .all(`run:${runId}`)
      .map((row) => ({
        id: String(row.id),
        subject: String(row.subject),
        body: String(row.body),
        priority: String(row.priority)
      }))

  it('resolves explicit command timeouts, defaults to 55 min, and skips intentional daemons', () => {
    expect(resolveCommandTimeoutMs({ timeout: 120_000 })).toBe(120_000)
    expect(resolveCommandTimeoutMs({ NotificationTimeoutSeconds: 180 })).toBe(180_000)
    expect(resolveCommandTimeoutMs({ timeoutSeconds: 90 })).toBe(90_000)
    expect(resolveCommandTimeoutMs(undefined, 'pytest --timeout 30m tests/')).toBe(30 * MINUTE)
    expect(resolveCommandTimeoutMs(undefined, './soak.sh --timeout=90s')).toBe(90_000)
    expect(resolveCommandTimeoutMs(undefined, 'timeout 20m make build')).toBe(20 * MINUTE)
    expect(resolveCommandTimeoutMs(undefined, 'make build')).toBeUndefined()

    expect(openTurnBackgroundCommandBlocksWorker('antigravity')).toBe(true)
    expect(openTurnBackgroundCommandBlocksWorker('claude')).toBe(false)
    expect(openTurnBackgroundCommandBlocksWorker('codex')).toBe(false)

    const daemonOnly = classifyWorkerWait({
      agent: 'antigravity',
      turn: 'open',
      turnKey: 'turn-1',
      waitStartedAt: T0,
      waitAnchor: 'bg:dev',
      foregroundCommands: [],
      backgroundCommands: [{ id: 'bg:dev', label: 'pnpm dev', isDaemon: true, startedAt: T0 }]
    })
    expect(daemonOnly).toMatchObject({ kind: 'model', thresholdMs: WORKER_MODEL_WAIT_MS })

    const customDeadline = classifyWorkerWait({
      agent: 'claude',
      turn: 'open',
      turnKey: 'turn-1',
      waitStartedAt: T0,
      waitAnchor: 'cmd:1',
      foregroundCommands: [
        { id: 'cmd:1', label: 'pnpm test', timeoutMs: 12 * MINUTE, startedAt: T0 }
      ],
      backgroundCommands: []
    })
    expect(customDeadline).toMatchObject({ kind: 'command', deadlineMs: 12 * MINUTE })

    const defaultDeadline = classifyWorkerWait({
      agent: 'codex',
      turn: 'ended',
      turnKey: 'bg:1',
      waitStartedAt: T0,
      waitAnchor: 'bg:1',
      foregroundCommands: [],
      backgroundCommands: [{ id: 'bg:1', label: './soak.sh', startedAt: T0 }]
    })
    expect(defaultDeadline).toMatchObject({ kind: 'command', deadlineMs: WORKER_COMMAND_WAIT_MS })
  })

  it('excludes Mac sleep intervals and notifies on resume', () => {
    let now = T0
    const onResume = vi.fn()
    const tracker = new SilenceSleepTracker(() => now, onResume)
    tracker.activate()
    now += 10 * MINUTE
    publishSystemSuspend()
    now += 45 * MINUTE
    expect(tracker.isSuspended()).toBe(true)
    expect(tracker.sleptMs(now)).toBe(45 * MINUTE)
    publishSystemResume()
    expect(tracker.isSuspended()).toBe(false)
    expect(tracker.sleptMs(now)).toBe(45 * MINUTE)
    expect(onResume).toHaveBeenCalledTimes(1)
    tracker.deactivate()
  })

  it('wakes the worker at 1st deadline, escalates once at 2nd with #58380 wording, and survives restart', async () => {
    const firstAt = T0 + 55 * MINUTE
    const first = await evaluateCommandDeadline({
      db,
      target,
      from: 'term_worker',
      waitKey: 'wait:soak',
      turn: 'ended',
      commands: ['./soak.sh'],
      waitStartedAt: T0,
      deadlineMs: WORKER_COMMAND_WAIT_MS,
      awakeElapsedMs: 55 * MINUTE,
      sleptNowMs: 0,
      now: firstAt,
      lastOutput: 'token=ghp_secret12345678901234567890123456789012 still running',
      reportMissingOutput: true,
      deps: {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: (h, t) => notified.push([h, t])
      }
    })
    expect(first).toEqual({
      status: 'armed-second',
      remainingMs: WORKER_COMMAND_WAIT_MS,
      firstDeadline: { at: firstAt, sleptAt: 0 }
    })
    expect(workerWakes()).toHaveLength(1)
    expect(workerWakes()[0]!.body).toContain('your wait on `./soak.sh` reached 55 min.')
    expect(workerWakes()[0]!.body).toContain('Nothing was stopped.')
    expect(leadEscalations()).toEqual([])

    // Simulated Orca restart mid-way between 1st and 2nd deadline (firstDeadline undefined in memory).
    const midRestart = await evaluateCommandDeadline({
      db,
      target,
      from: 'term_worker',
      waitKey: 'wait:soak',
      turn: 'ended',
      commands: ['./soak.sh'],
      waitStartedAt: T0,
      deadlineMs: WORKER_COMMAND_WAIT_MS,
      awakeElapsedMs: 80 * MINUTE,
      sleptNowMs: 0,
      now: firstAt + 25 * MINUTE,
      deps: {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: (h, t) => notified.push([h, t])
      }
    })
    expect(midRestart).toEqual({
      status: 'wait',
      remainingMs: 30 * MINUTE,
      firstDeadline: { at: firstAt, sleptAt: 0 }
    })
    expect(workerWakes()).toHaveLength(1)
    expect(leadEscalations()).toEqual([])

    // Second deadline after restart: wakes worker again AND sends ONE instant-steering lead note.
    const secondAt = firstAt + 55 * MINUTE
    const second = await evaluateCommandDeadline({
      db,
      target,
      from: 'term_worker',
      waitKey: 'wait:soak',
      turn: 'ended',
      commands: ['./soak.sh'],
      waitStartedAt: T0,
      deadlineMs: WORKER_COMMAND_WAIT_MS,
      awakeElapsedMs: 110 * MINUTE,
      sleptNowMs: 0,
      now: secondAt,
      lastOutput: 'token=ghp_secret12345678901234567890123456789012 still running',
      reportMissingOutput: true,
      deps: {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: (h, t) => notified.push([h, t])
      }
    })
    expect(second).toEqual({ status: 'done' })
    expect(workerWakes()).toHaveLength(2)
    expect(workerWakes()[1]!.body).toContain('reached 55 min a second time')
    const escalations = leadEscalations()
    expect(escalations).toHaveLength(1)
    expect(escalations[0]!.priority).toBe('high')
    expect(escalations[0]!.subject).toBe('Worker command wait reached its deadline a second time')
    expect(escalations[0]!.body).toContain('`./soak.sh`')
    expect(escalations[0]!.body).toContain('It sent you no report on this task before that.')
    expect(escalations[0]!.body).not.toContain('ghp_secret')
    expect(escalations[0]!.body).toContain(`worker-read --dispatch ${dispatchId}`)
    expect(notified).toContainEqual([`run:${runId}`, 'escalation'])

    // A further restart never sends a duplicate lead note or 3rd wake.
    const repeat = await evaluateCommandDeadline({
      db,
      target,
      from: 'term_worker',
      waitKey: 'wait:soak',
      turn: 'ended',
      commands: ['./soak.sh'],
      waitStartedAt: T0,
      deadlineMs: WORKER_COMMAND_WAIT_MS,
      awakeElapsedMs: 180 * MINUTE,
      sleptNowMs: 0,
      now: secondAt + 70 * MINUTE,
      deps: {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: (h, t) => notified.push([h, t])
      }
    })
    expect(repeat).toEqual({ status: 'done' })
    expect(workerWakes()).toHaveLength(2)
    expect(leadEscalations()).toHaveLength(1)
  })

  it('skips wake when command ends or worker finishes while wakeability is in flight', async () => {
    let valid = true
    let resolveProbe!: (reason: null) => void
    const pending = evaluateCommandDeadline({
      db,
      target,
      from: 'term_worker',
      waitKey: 'wait:race',
      turn: 'open',
      commands: ['pnpm test'],
      waitStartedAt: T0,
      deadlineMs: WORKER_COMMAND_WAIT_MS,
      awakeElapsedMs: 55 * MINUTE,
      sleptNowMs: 0,
      now: T0 + 55 * MINUTE,
      isStillValid: () => valid,
      deps: {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: (h, t) => notified.push([h, t]),
        checkWorkerWakeability: () => new Promise<null>((resolve) => (resolveProbe = resolve))
      }
    })
    valid = false
    resolveProbe(null)
    expect(await pending).toEqual({ status: 'done' })
    expect(workerWakes()).toEqual([])
    expect(leadEscalations()).toEqual([])

    // Now test worker finishing (dispatch completed) at the exact deadline moment.
    let resolveFinishProbe!: (reason: null) => void
    const pendingFinish = evaluateCommandDeadline({
      db,
      target,
      from: 'term_worker',
      waitKey: 'wait:finish-race',
      turn: 'open',
      commands: ['pnpm test'],
      waitStartedAt: T0,
      deadlineMs: WORKER_COMMAND_WAIT_MS,
      awakeElapsedMs: 55 * MINUTE,
      sleptNowMs: 0,
      now: T0 + 55 * MINUTE,
      deps: {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: (h, t) => notified.push([h, t]),
        checkWorkerWakeability: () => new Promise<null>((resolve) => (resolveFinishProbe = resolve))
      }
    })
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatchId)
    resolveFinishProbe(null)
    expect(await pendingFinish).toEqual({ status: 'done' })
    expect(workerWakes()).toEqual([])
    expect(leadEscalations()).toEqual([])
  })

  it.each([
    [{ kind: 'closed-chat' as const }, 'its chat was closed'],
    [
      { kind: 'usage-limit' as const, detail: 'automatic continue is off in Settings' },
      'usage limit'
    ],
    [{ kind: 'adopted-turn' as const }, 'active turn cannot take mail']
  ])('tells the lead once right away when unwakeable at deadline (%o)', async (reason, snippet) => {
    const outcome = await evaluateCommandDeadline({
      db,
      target,
      from: 'term_worker',
      waitKey: `wait:${reason.kind}`,
      turn: 'open',
      commands: ['make'],
      waitStartedAt: T0,
      deadlineMs: WORKER_COMMAND_WAIT_MS,
      awakeElapsedMs: 55 * MINUTE,
      sleptNowMs: 0,
      now: T0 + 55 * MINUTE,
      deps: {
        getDb: () => db,
        isWaitingForMail: () => false,
        notify: (h, t) => notified.push([h, t]),
        checkWorkerWakeability: () => reason
      }
    })
    expect(outcome).toEqual({ status: 'done' })
    expect(workerWakes()).toEqual([])
    const escalations = leadEscalations()
    expect(escalations).toHaveLength(1)
    expect(escalations[0]!.subject).toBe('Worker could not be woken at its command deadline')
    expect(escalations[0]!.body).toContain(snippet)
  })
})
