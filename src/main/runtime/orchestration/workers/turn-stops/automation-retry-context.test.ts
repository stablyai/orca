import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { resolveDeclaredCallerParty } from '../../addressing/orchestration-party'
import { mintStructuredWorkerPaneKey } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { automationRetryContext } from './automation-retry-context'
import { settleFailedWorkerTurn, turnFailureReportId } from './worker-turn-failure-settlement'
import { describeStop } from './worker-turn-stop-wording'

const HANDLE = 'term_worker'
const TURN = 'proc-1:1000'

const dbs: OrchestrationDb[] = []
afterEach(() => {
  for (const d of dbs.splice(0)) {
    d.close()
  }
})

function seed(coordinatorHandle: string | null) {
  const d = new OrchestrationDb(':memory:')
  dbs.push(d)
  const run = d.createRun({ objective: 'review', coordinatorHandle, coordinatorPaneKey: null })
  const task = d.createTask({ spec: 'review diff', runId: run.id })
  const id = d.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  }).dispatch.id
  d.prepareStartingWorkerAuthority({
    dispatchId: id,
    paneKey: mintStructuredWorkerPaneKey(testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')),
    processIncarnation: 'inc-1',
    worktreeId: 'wt-1',
    effects: [],
    setupState: 'not_applicable',
    handle: HANDLE,
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    terminalOwnership: 'created'
  })
  d.markWorkerDispatchReady(id)
  const failedBody = () => {
    const deps = { getDb: () => d, notify: () => {}, isWaitingForMail: () => false }
    const failure = {
      from: HANDLE,
      turnKey: TURN,
      requestError: { text: 'Provider closed.', facts: {} }
    }
    const dispatch = d.getDispatchContextById(id)!
    expect(settleFailedWorkerTurn(d, { kind: 'local', dispatch }, failure, deps)).toBe('settled')
    return d.getMessageById(turnFailureReportId(id, TURN))!.body
  }
  return { d, run, task, id, failedBody }
}

describe('automation retry context', () => {
  it('names the automation caller and Run in the failed-worker retry command', () => {
    const w = seed('automation:nightly')
    expect(w.failedBody()).toContain(
      `orchestration worker-start --task ${w.task.id} --retry-of ${w.id} --from automation:nightly --run ${w.run.id}\``
    )
  })

  it('keeps the terminal-coordinated retry command unchanged', () => {
    const w = seed('term_coord')
    const body = w.failedBody()
    expect(body).toContain(`\`orchestration worker-start --task ${w.task.id} --retry-of ${w.id}\``)
    expect(body).not.toContain('--from')
  })

  it('stays off for a creator Dispatch, a Run with no coordinator, and a legacy Run', () => {
    const w = seed('automation:nightly')
    const child = { creator_dispatch_id: w.id, run_id: w.run.id }
    expect(automationRetryContext(w.d, child)).toBeUndefined()
    expect(automationRetryContext(w.d, w.d.getDispatchContextById(w.id)!)).toEqual({
      from: 'automation:nightly',
      runId: w.run.id
    })
    w.d.db.prepare('UPDATE runs SET legacy = 1 WHERE id = ?').run(w.run.id)
    expect(automationRetryContext(w.d, w.d.getDispatchContextById(w.id)!)).toBeUndefined()
    const none = seed(null)
    expect(automationRetryContext(none.d, none.d.getDispatchContextById(none.id)!)).toBeUndefined()
  })

  it('keeps --retry-of for an automation caller when the Task is back to ready', () => {
    const stop = {
      from: HANDLE,
      reason: 'errored',
      lastOutput: undefined,
      settled: 'failed'
    } as const
    const context = { task: 't', taskId: 'task_1', dispatchId: 'ctx_1', taskReady: true }
    expect(describeStop(stop, context)).toContain('`orchestration worker-start --task task_1` ')
    expect(
      describeStop(stop, {
        ...context,
        automationRetry: { from: 'automation:nightly', runId: 'run_1' }
      })
    ).toContain(
      '`orchestration worker-start --task task_1 --retry-of ctx_1 --from automation:nightly --run run_1`'
    )
  })

  it('refuses an automation id that capability masking would rewrite', () => {
    const d = new OrchestrationDb(':memory:')
    dbs.push(d)
    expect(() => resolveDeclaredCallerParty('automation:dcap_abcdefghijklmnopqrst', d)).toThrow(
      'automation:dcap_abcdefghijklmnopqrst is not a valid automation caller: its id must not contain a Dispatch capability token'
    )
    expect(resolveDeclaredCallerParty('automation:dcap_short', d).terminalHandle).toBe(
      'automation:dcap_short'
    )
  })
})
