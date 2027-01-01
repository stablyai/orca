import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { recordMessageSenderDispatch } from '../../runtime/orchestration/db/messages/message-sender-dispatch'
import { recordRemoteDispatchState } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import {
  adoptRemoteAttempt,
  recordRemoteStart,
  reserveRemotePlacement
} from '../../runtime/orchestration/db/remote-owned/remote-placements'
import { openRemoteRunLink } from '../../runtime/orchestration/db/remote-owned/remote-run-links'
import type { BotItemLinkView } from '#shared/bots/items/bot-items'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import { BotItemLinkJoin } from './bot-items-link-join'

describe('remote item worker links', () => {
  let db: OrchestrationDb
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
  })
  afterEach(() => {
    db.close()
  })

  function newJoin(): BotItemLinkJoin {
    const dbs = { getOrchestrationDb: () => db, getOrchestrationFleetAgentStatusSnapshot: () => [] }
    const host = { getAgentStatusSnapshotFn: null }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a worker with no terminal reads the DB and an empty status snapshot only.
    const runtime = { parts: { orchestration: dbs, host } } as unknown as BotWorkRuntime
    const join = new BotItemLinkJoin(runtime, () => ({ pr: {}, issue: {} }))
    db.workerStatusListener = (dispatchId, change) =>
      join.workersWritten(dispatchId === null ? [] : [dispatchId], change === 'deleted')
    return join
  }

  async function itemLink(
    dispatchId: string,
    join = newJoin()
  ): Promise<Extract<BotItemLinkView, { kind: 'dispatch' }>> {
    const reads = await join.readLinkedWorkers([dispatchId])
    const view = join.linkView(
      { itemUid: 'item', kind: 'dispatch', ref: dispatchId, addedEvent: 1 },
      reads.get(dispatchId)
    )
    if (view.kind !== 'dispatch') {
      throw new Error('expected a dispatch link')
    }
    return view
  }

  it('shows a remote-owned worker’s live state, worker_done report, and follow-up latest', async () => {
    const server = {
      environmentId: 'env_studio',
      name: 'Mac Studio',
      peerFingerprint: 'fp_studio',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    const runId = db.runs.createRun({
      objective: 'Remote item work',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    }).id
    const link = openRemoteRunLink(db, runId, server)
    const taskId = 'task_remote_item_1'
    reserveRemotePlacement(db, {
      link,
      taskId,
      requestKey: 'k1',
      create: { spec: 'Run build on Studio' },
      creator: { kind: 'system' },
      originRef: 'bot-item:item_1'
    })
    recordRemoteStart(db, {
      conversationId: link.conversation_id,
      taskId,
      dispatchId: 'ctx_remote_1',
      requestKey: 'k1',
      agent: 'codex'
    })
    const join = newJoin()
    const working = await itemLink('ctx_remote_1', join)
    expect(working).toMatchObject({
      ref: 'ctx_remote_1',
      latest: null,
      state: 'working',
      host: 'Mac Studio',
      agent: 'codex',
      report: null
    })

    recordRemoteDispatchState(db, 'ctx_remote_1', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
    db.workerReports.settleRemoteAttemptResult({
      taskId,
      dispatchId: 'ctx_remote_1',
      outcome: 'succeeded',
      result: JSON.stringify({ subject: 'Build green', body: 'All tests passed on Mac Studio.' }),
      correctedUnobservedPrompt: false
    })
    const done = await itemLink('ctx_remote_1', join)
    expect(done).toMatchObject({
      ref: 'ctx_remote_1',
      latest: null,
      state: 'completed',
      host: 'Mac Studio',
      report: { subject: 'Build green', body: 'All tests passed on Mac Studio.' }
    })

    // A follow-up on the remote server whose Task exists only on the server still shows as latest with its worker_done report.
    adoptRemoteAttempt(db, link, {
      taskId: 'task_server_only_followup',
      dispatchId: 'ctx_remote_followup',
      agent: 'codex',
      earlierDispatchId: 'ctx_remote_1',
      followUpOfDispatchId: 'ctx_remote_1'
    })
    recordRemoteDispatchState(db, 'ctx_remote_followup', {
      status: 'completed',
      worker_state: 'succeeded',
      last_failure: null,
      agent: 'codex'
    })
    const msg = db.messages.insertMessage({
      from: 'term_remote_worker',
      to: `run:${runId}`,
      subject: 'Follow-up done',
      body: 'Applied review feedback.',
      type: 'worker_done',
      payload: JSON.stringify({
        taskId: 'task_server_only_followup',
        dispatchId: 'ctx_remote_followup',
        outcome: 'succeeded'
      }),
      runId
    })
    recordMessageSenderDispatch(db, msg.id, 'ctx_remote_followup')
    const followed = await itemLink('ctx_remote_1', join)
    expect(followed).toMatchObject({
      ref: 'ctx_remote_1',
      latest: 'ctx_remote_followup',
      state: 'completed',
      host: 'Mac Studio',
      report: { subject: 'Follow-up done', body: 'Applied review feedback.' }
    })
  })
})
