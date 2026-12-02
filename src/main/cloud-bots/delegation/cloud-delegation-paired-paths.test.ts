// DESIGN 4.4.7 (rev 3.17): a cloud row's placeholder link values never resolve to a real conversation
// or environment, so every paired-server reader of remote_placements and remote_dispatches skips it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  getRemoteDispatch,
  listOwedRemoteStops,
  listRemoteDispatches,
  oweRemoteDispatchStop
} from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import {
  closeRemoteRunLinksOfChangedPairing,
  closeRemoteRunLinksOfRemovedServer,
  getRemoteRunLink,
  listOwedRemoteRunCancels,
  openRemoteRunLink,
  remoteServerPin
} from '../../runtime/orchestration/db/remote-owned/remote-run-links'
import { importRemoteOwnedItem } from '../../runtime/orchestration/db/remote-owned/remote-owned-import'
import { currentRemoteAttempt } from '../../runtime/orchestration/db/remote-owned/remote-placements'
import {
  peerMailRelayEnvironments,
  peerMailRelayWants
} from '../../runtime/orchestration/federation/peer-mail/peer-mail-relay-environments'
import { remoteServerName } from '../../runtime/orchestration/federation/remote-owned/remote-owned-reads'
import type { OrchestrationWorkerServer } from '../../runtime/orchestration/federation/environment-transport'
import { reserveCloudDelegation } from './cloud-delegation-records'
import {
  CLOUD_DELEGATION_ENVIRONMENT_ID,
  cloudDelegationConversationId,
  cloudDelegationDispatchId,
  delegationAttemptId
} from './cloud-delegation-ids'

// Fixed and past any retry backoff, so an owed stop is due if it is listed at all.
const PAST_EVERY_BACKOFF = Date.UTC(2100, 0, 1)

const DEV_B: OrchestrationWorkerServer = {
  environmentId: 'env_b',
  name: 'devB',
  peerFingerprint: 'host_b',
  homePeerFingerprint: 'cred_a',
  pairingRevision: 1
}

describe('paired-server paths skip cloud delegation rows', () => {
  let db: OrchestrationDb
  let runId: string
  let dispatchId: string
  let taskId: string

  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    runId = db.createRun({
      objective: 'Ship',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: null
    }).id
    // A real paired link in the same Run, so a reader that confused the two would find one.
    openRemoteRunLink(db, runId, DEV_B)
    dispatchId = cloudDelegationDispatchId('key')
    const reserved = reserveCloudDelegation(db, {
      runId,
      taskId: 'task_000000000001',
      dispatchId,
      attemptId: delegationAttemptId(dispatchId),
      requestKey: 'key',
      consumer: 'cdc_a',
      consumerGeneration: 0,
      account: 'org_1',
      request: '{}',
      agent: 'claude',
      create: { spec: 'fix it' }
    })
    taskId = reserved.task.id
    oweRemoteDispatchStop(db, dispatchId, 'stop-intent')
  })

  afterEach(() => db.close())

  it('the placeholder conversation names no link, and the placement holds the Task without one', () => {
    expect(getRemoteRunLink(db, cloudDelegationConversationId(runId))).toBeUndefined()
    expect(currentRemoteAttempt(db, taskId)?.dispatch_id).toBe(dispatchId)
  })

  it('no pull loop, owed stop or owed cancel is ever scheduled for the placeholder environment', () => {
    expect(peerMailRelayEnvironments(db)).toEqual(new Set(['env_b']))
    expect(peerMailRelayWants(db, CLOUD_DELEGATION_ENVIRONMENT_ID)).toBe(false)
    expect(getRemoteDispatch(db, dispatchId)?.stop_owed).toBe(1)
    expect(listOwedRemoteStops(db, CLOUD_DELEGATION_ENVIRONMENT_ID, PAST_EVERY_BACKOFF)).toEqual([])
    expect(listOwedRemoteStops(db, 'env_b', PAST_EVERY_BACKOFF)).toEqual([])
    expect(listOwedRemoteRunCancels(db, CLOUD_DELEGATION_ENVIRONMENT_ID)).toEqual([])
  })

  it("a server's queue can't settle a cloud attempt, and closing or re-pairing servers leaves it held", () => {
    expect(() =>
      importRemoteOwnedItem(db, remoteServerPin(DEV_B), {
        conversationId: cloudDelegationConversationId(runId),
        sequence: 1,
        messageId: 'state_1',
        kind: 'worker_state',
        // A well-formed result for the cloud attempt, as a server would send one.
        payload: JSON.stringify({
          v: 1,
          id: 'state_1',
          homeRunId: runId,
          peerRunId: 'run_on_b',
          dispatch: {
            id: dispatchId,
            taskId,
            status: 'completed',
            workerState: 'succeeded',
            lastFailure: null,
            agent: 'claude'
          },
          task: { status: 'completed', result: 'done' },
          correctedUnobservedPrompt: false,
          removed: null
        })
      })
    ).toThrow(/names no Run this Orca placed/)
    const notify = vi.fn()
    closeRemoteRunLinksOfRemovedServer(db, CLOUD_DELEGATION_ENVIRONMENT_ID, 'removed', notify)
    closeRemoteRunLinksOfChangedPairing(
      db,
      { ...remoteServerPin(DEV_B), environment_id: CLOUD_DELEGATION_ENVIRONMENT_ID },
      'x',
      notify
    )
    closeRemoteRunLinksOfRemovedServer(db, 'env_b', 'removed', notify)
    expect(currentRemoteAttempt(db, taskId)?.dispatch_id).toBe(dispatchId)
    expect(db.getTask(taskId)?.status).toBe('dispatched')
  })

  it('worker lists show it as Orca Cloud with no link, and its name never resolves a saved server', async () => {
    const listed = listRemoteDispatches(db, { runId, limit: 10 }).find(
      (row) => row.dispatch_id === dispatchId
    )
    expect(listed).toMatchObject({ link_state: null, server_name: null, peer_kind: 'cloud' })
    const resolve = vi.fn(async () => {
      throw new Error('not a saved server')
    })
    await expect(
      remoteServerName(
        { resolveOrchestrationWorkerServer: resolve },
        CLOUD_DELEGATION_ENVIRONMENT_ID
      )
    ).resolves.toBe('Orca Cloud')
    expect(resolve).not.toHaveBeenCalled()
  })
})
