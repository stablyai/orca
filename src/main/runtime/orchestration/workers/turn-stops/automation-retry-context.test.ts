import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { mintStructuredWorkerPaneKey } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { automationRetryContext } from './automation-retry-context'
import { settleFailedWorkerTurn, turnFailureReportId } from './worker-turn-failure-settlement'

const HANDLE = 'term_worker'
const TURN = 'proc-1:1000'

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})

function seed(coordinatorHandle: string | null) {
  const d = (db = new OrchestrationDb(':memory:'))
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
})
