import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import '../contract-constants'
import '../messages/mailbox-routing-page'
import '../dispatch-row-writer'
import '../attempt-outcome-projection'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import type { OrchestrationWorkerServer } from '../../federation/environment-transport'
import { recordRemoteDispatchState } from '../remote-owned/remote-dispatch-records'
import { recordRemoteStart, reserveRemotePlacement } from '../remote-owned/remote-placements'
import { openRemoteRunLink } from '../remote-owned/remote-run-links'

const SERVER: OrchestrationWorkerServer = {
  environmentId: 'env_server',
  name: 'Server',
  peerFingerprint: 'fp_server',
  homePeerFingerprint: 'fp_home',
  pairingRevision: 1
}

describe('OrchestrationDb worker Dispatch settlement reasons', () => {
  let db: OrchestrationDb | undefined
  let remoteDb: OrchestrationDb | undefined

  afterEach(() => {
    db?.close()
    remoteDb?.close()
  })

  function createDb(): OrchestrationDb {
    db = new OrchestrationDb(':memory:')
    return db
  }

  it('names the current local Dispatch when a report for the superseded one is rejected', () => {
    const d = createDb()
    const run = d.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const task = d.createTask({ runId: run.id, spec: 'stale report' })
    const first = d.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    d.failWorkerStart(first.dispatch.id, 'agent_readiness', 'first failed')
    const second = d.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      retryOf: first.dispatch.id,
      startOptions: {}
    })
    d.prepareStartingWorkerAuthority({
      dispatchId: second.dispatch.id,
      handle: 'term_replacement',
      paneKey: 'tab_replacement:leaf_replacement',
      processIncarnation: 'runtime:pty:2',
      worktreeId: 'repo::worktree',
      setupState: 'not_applicable',
      effects: []
    })
    d.markWorkerDispatchReady(second.dispatch.id)

    const settlement = d.settleWorkerReport({
      taskId: task.id,
      dispatchId: first.dispatch.id,
      outcome: 'succeeded',
      result: '{}'
    })
    expect(settlement).toMatchObject({ action: 'rejected' })
    expect(settlement.action === 'rejected' ? settlement.reason : '').toContain(
      `The current dispatch is ${second.dispatch.id}.`
    )
  })

  it('names an accepted remote Dispatch when the local Dispatch has failed', () => {
    const d = createDb()
    const run = d.createRun({
      objective: 'o',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    })
    const task = d.createTask({ runId: run.id, spec: 'remote replacement' })
    const first = d.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      startOptions: {}
    })
    d.failWorkerStart(first.dispatch.id, 'agent_readiness', 'local start failed')

    const link = openRemoteRunLink(d, run.id, SERVER)
    reserveRemotePlacement(d, {
      link,
      taskId: task.id,
      requestKey: 'remote-request',
      retryOf: first.dispatch.id,
      retriesAttemptHere: true,
      creator: { kind: 'system' }
    })
    remoteDb = new OrchestrationDb(':memory:')
    const peerRunId = remoteDb.admitPeerRun({
      peerFingerprint: SERVER.homePeerFingerprint,
      peerRun: { runId: run.id, conversationId: link.conversation_id, label: 'home' }
    }).run_id
    remoteDb.createTask({ id: task.id, spec: 'remote replacement', runId: peerRunId })
    const remoteDispatch = createRootDispatch(remoteDb, task.id, 'term_remote')
    recordRemoteStart(d, {
      conversationId: link.conversation_id,
      taskId: task.id,
      dispatchId: remoteDispatch.id,
      requestKey: 'remote-request',
      peerRunId
    })

    const settlement = d.settleWorkerReport({
      taskId: task.id,
      dispatchId: first.dispatch.id,
      outcome: 'succeeded',
      result: '{}'
    })
    expect(settlement).toMatchObject({ action: 'rejected', code: 'inactive_dispatch' })
    expect(settlement.action === 'rejected' ? settlement.reason : '').toContain(
      `The current dispatch is ${remoteDispatch.id}.`
    )

    const staleRemoteSettlement = d.settleRemoteAttemptResult({
      taskId: task.id,
      dispatchId: 'ctx_stale_remote',
      outcome: 'succeeded',
      result: '{}',
      correctedUnobservedPrompt: false
    })
    expect(staleRemoteSettlement).toMatchObject({ action: 'rejected', code: 'stale_dispatch' })
    expect(
      staleRemoteSettlement.action === 'rejected' ? staleRemoteSettlement.reason : ''
    ).toContain(`The current dispatch is ${remoteDispatch.id}.`)

    recordRemoteDispatchState(d, remoteDispatch.id, {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: null
    })
    const completedRemoteSettlement = d.settleRemoteAttemptResult({
      taskId: task.id,
      dispatchId: remoteDispatch.id,
      outcome: 'succeeded',
      result: '{}',
      correctedUnobservedPrompt: false
    })
    expect(completedRemoteSettlement).toMatchObject({ action: 'settled', outcome: 'succeeded' })

    const lateLocalSettlement = d.settleWorkerReport({
      taskId: task.id,
      dispatchId: first.dispatch.id,
      outcome: 'succeeded',
      result: '{}'
    })
    expect(lateLocalSettlement).toMatchObject({ action: 'rejected', code: 'inactive_dispatch' })
    expect(lateLocalSettlement.action === 'rejected' ? lateLocalSettlement.reason : '').not.toContain(
      `The current dispatch is ${remoteDispatch.id}.`
    )
  })
})
