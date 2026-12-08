import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import { hasRelayedWorkerReport } from '../../db/worker-presence/worker-presence-store'
import {
  classifyCommandWait,
  evaluateCommandDeadline,
  isDevServerCommand,
  WORKER_COMMAND_WAIT_MS
} from './worker-command-deadline'
import { stopReportId, type WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import type { WorkerWakeabilityCheck } from './worker-wake-delivery'

const MINUTE = 60_000
const SESSION = testOrcaSessionId('33333333-3333-4333-8333-333333333333')

describe('worker command deadline policy', () => {
  let db: OrchestrationDb
  let runId: string
  let dispatchId: string
  let target: {
    kind: 'local'
    dispatch: NonNullable<ReturnType<OrchestrationDb['getDispatchContext']>>
  }

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'test deadlines',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: 'tab_c:11111111-1111-4111-8111-111111111111'
    })
    runId = run.id
    const dispatch = createRootDispatch(
      db,
      db.createTask({ spec: 'ship it', runId }).id,
      formatOrcaSessionAddress(SESSION)
    )
    dispatchId = dispatch.id
    target = { kind: 'local', dispatch }
  })

  afterEach(() => {
    db.close()
  })

  const deps = (check?: WorkerWakeabilityCheck): WorkerTurnStopReportDeps => ({
    getDb: () => db,
    isWaitingForMail: () => false,
    notify: () => {},
    checkWorkerWakeability: check
  })

  const workerMail = () =>
    db.db
      .prepare(
        'SELECT id, from_handle, subject, body FROM messages WHERE to_handle = ? ORDER BY rowid'
      )
      .all(`dispatch:${dispatchId}`)
      .map((row) => ({
        id: String(row.id),
        from: String(row.from_handle),
        subject: String(row.subject),
        body: String(row.body)
      }))

  const leadMail = () => db.getUnreadRunMailbox(runId, 100, ['escalation'])

  it('exempts dev servers and daemons while keeping finite commands', () => {
    for (const command of [
      'pnpm dev',
      'npm run dev',
      'vite',
      'next dev',
      'uvicorn app:app',
      'rails s'
    ]) {
      expect(isDevServerCommand(command), command).toBe(true)
    }
    for (const command of ['pnpm test', 'vite build', 'gh pr checks 1 --watch', 'make build']) {
      expect(isDevServerCommand(command), command).toBe(false)
    }
    expect(classifyCommandWait([{ command: 'pnpm dev' }])).toBeNull()
    expect(classifyCommandWait([{ command: 'node custom.mjs', isDaemon: true }])).toBeNull()
    expect(classifyCommandWait([{ command: 'pnpm dev' }, { command: 'pnpm test' }])).toEqual([
      'pnpm test'
    ])
  })

  it('wakes the worker at 55 min, repeats every 55 min with no lead notes, and dedupes across restart', async () => {
    const start = 1_700_000_000_000
    const base = {
      db,
      target,
      from: formatOrcaSessionAddress(SESSION),
      waitKey: 'background:100',
      commands: ['gh pr checks 123 --watch'],
      waitStartedAt: start,
      deps: deps(async () => null)
    }

    // 55 min: 1st wake, zero lead notes.
    const first = await evaluateCommandDeadline({ ...base, now: start + 55 * MINUTE })
    expect(first).toEqual({
      status: 'wait',
      remainingMs: WORKER_COMMAND_WAIT_MS,
      lastWakeAt: start + 55 * MINUTE
    })
    expect(workerMail()).toEqual([
      expect.objectContaining({
        from: BACKGROUND_WAKE_SENDER,
        subject: 'Command wait reached 55 min',
        body: expect.stringContaining('has run 55 min. Nothing was stopped.')
      })
    ])
    expect(leadMail()).toEqual([])

    // Restart at 80 min (in-memory lastWakeAt lost): reads stored 1st wake, waits remaining 30 min.
    const afterRestart = await evaluateCommandDeadline({ ...base, now: start + 80 * MINUTE })
    expect(afterRestart).toEqual({
      status: 'wait',
      remainingMs: 30 * MINUTE,
      lastWakeAt: start + 55 * MINUTE
    })
    expect(workerMail()).toHaveLength(1)

    // 110 min: 2nd wake (plain message, still zero lead notes).
    const second = await evaluateCommandDeadline({ ...base, now: start + 110 * MINUTE })
    expect(second).toEqual({
      status: 'wait',
      remainingMs: WORKER_COMMAND_WAIT_MS,
      lastWakeAt: start + 110 * MINUTE
    })
    expect(workerMail()).toHaveLength(2)
    expect(leadMail()).toEqual([])

    // 165 min: 3rd wake, still repeating every 55 min with zero lead notes.
    const third = await evaluateCommandDeadline({ ...base, now: start + 165 * MINUTE })
    expect(third).toEqual({
      status: 'wait',
      remainingMs: WORKER_COMMAND_WAIT_MS,
      lastWakeAt: start + 165 * MINUTE
    })
    expect(workerMail()).toHaveLength(3)
    expect(leadMail()).toEqual([])
  })

  it('counts wall clock across Mac sleep with one wake on wakeup and next repeat 55 min later', async () => {
    const start = 1_700_000_000_000
    const out = await evaluateCommandDeadline({
      db,
      target,
      from: formatOrcaSessionAddress(SESSION),
      waitKey: 'background:sleep',
      commands: ['./soak.sh'],
      waitStartedAt: start,
      now: start + 150 * MINUTE,
      deps: deps(async () => null)
    })
    expect(out).toEqual({
      status: 'wait',
      remainingMs: WORKER_COMMAND_WAIT_MS,
      lastWakeAt: start + 150 * MINUTE
    })
    expect(workerMail()).toHaveLength(1)
    expect(leadMail()).toEqual([])
  })

  it('tells the lead once when the worker cannot be woken and stays silent across restarts', async () => {
    const start = 1_700_000_000_000
    let probeCalls = 0
    const input = {
      db,
      target,
      from: formatOrcaSessionAddress(SESSION),
      waitKey: 'background:unwakeable',
      commands: ['make test'],
      waitStartedAt: start,
      now: start + 55 * MINUTE,
      deps: deps(async () => {
        probeCalls += 1
        return 'closed-chat'
      })
    }

    expect(await evaluateCommandDeadline(input)).toEqual({ status: 'done' })
    expect(workerMail()).toEqual([])
    expect(leadMail()).toHaveLength(1)
    expect(leadMail()[0]!.body).toContain('its chat was closed')
    expect(probeCalls).toBe(1)

    // After restart, dedupes against the sent unwakeable lead note without re-probing or sending again.
    expect(await evaluateCommandDeadline({ ...input, now: start + 110 * MINUTE })).toEqual({
      status: 'done'
    })
    expect(leadMail()).toHaveLength(1)
    expect(probeCalls).toBe(1)
  })

  it('skips waking if the wait settled while the async wakeability probe was in flight', async () => {
    const gate = Promise.withResolvers<null>()
    let stillRunning = true
    const start = 1_700_000_000_000
    const pending = evaluateCommandDeadline({
      db,
      target,
      from: formatOrcaSessionAddress(SESSION),
      waitKey: 'background:race',
      commands: ['./job.sh'],
      waitStartedAt: start,
      now: start + 55 * MINUTE,
      isStillValid: () => stillRunning,
      deps: deps(() => gate.promise)
    })
    stillRunning = false
    gate.resolve(null)
    expect(await pending).toEqual({ status: 'done' })
    expect(workerMail()).toEqual([])
    expect(leadMail()).toEqual([])
  })

  it('reports legacy paired remote attachments unwakeable once', async () => {
    const start = 1_700_000_000_000
    const taskId = db.createTask({ spec: 'remote work', runId }).id
    const remoteOut = await evaluateCommandDeadline({
      db,
      target: { kind: 'remote', attachment: { dispatch_id: 'ctx_remote_1', task_id: taskId } },
      from: 'term_remote_worker',
      waitKey: 'background:remote',
      commands: ['./remote.sh'],
      waitStartedAt: start,
      now: start + 55 * MINUTE,
      deps: deps()
    })
    expect(remoteOut).toEqual({ status: 'done' })
    expect(
      hasRelayedWorkerReport(
        db,
        'ctx_remote_1',
        stopReportId('ctx_remote_1', 'unwakeable:deadline:background:remote')
      )
    ).toBe(true)
  })
})
