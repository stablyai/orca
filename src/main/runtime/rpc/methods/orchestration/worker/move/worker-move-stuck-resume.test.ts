import { afterEach, beforeEach, expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { openRemoteRunLink } from '../../../../../orchestration/db/remote-owned/remote-run-links'
import {
  recordRemoteStart,
  reserveRemotePlacement,
  settleRemoteAttemptHere
} from '../../../../../orchestration/db/remote-owned/remote-placements'
import { getRemotePlacement } from '../../../../../orchestration/db/remote-owned/remote-placement-hold'
import {
  failTaskMove,
  setTaskMovePhase
} from '../../../../../orchestration/db/session-archive/session-archive-records'
import { FederationLeaseMonitor } from '../../../../../orchestration/federation/lease/federation-lease-monitor'
import { takeMove } from './worker-move-plan'
import { rollBackStuckReplacement } from './worker-move-stuck-resume'

let db: OrchestrationDb

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})

afterEach(() => db.close())

function server(environmentId: string) {
  return {
    environmentId,
    name: environmentId,
    peerFingerprint: `fp-${environmentId}`,
    homePeerFingerprint: 'home-fp',
    pairingRevision: 1
  }
}

/** A lost worker whose automatic resume to the replacement pod sent a start that never answered. */
function stuckAutoReplacement() {
  const run = db.runs.createRun({
    objective: 'o',
    coordinatorHandle: 'term_c',
    coordinatorPaneKey: null
  })
  const lostHost = openRemoteRunLink(db, run.id, server('env-deleted-pod'))
  reserveRemotePlacement(db, {
    link: lostHost,
    taskId: 'task-1',
    requestKey: 'req-first',
    creator: { kind: 'system' },
    create: { spec: 'do work' }
  })
  recordRemoteStart(db, {
    conversationId: lostHost.conversation_id,
    taskId: 'task-1',
    dispatchId: 'd-lost',
    requestKey: 'req-first'
  })
  // Started before its host was lost, so the loss covers it.
  db.db.prepare(`UPDATE remote_dispatches SET created_at = '2026-12-01 09:59:00'`).run()
  const monitor = new FederationLeaseMonitor({
    db: () => db,
    transport: () => null,
    evidence: null,
    config: {
      probeIntervalMs: 10_000,
      probeTimeoutMs: 5_000,
      suspectAfterMs: 45_000,
      evidenceIntervalMs: 60_000,
      laptopGraceMs: 120_000,
      awayMaxMs: 600_000
    },
    now: () => Date.parse('2026-12-01T10:00:00Z')
  })
  monitor.confirmServerLost('env-deleted-pod')
  const host = {
    getOrchestrationDb: () => db,
    parts: { orchestration: { getFederationLeases: () => monitor } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: takeMove and the rollback read only these two members.
  const runtime = host as unknown as OrcaRuntimeService
  const source = { taskId: 'task-1', environmentId: 'env-deleted-pod', conversationId: null }

  // The automatic resume to the replacement pod sent its start, which never answered.
  const auto = takeMove(runtime, source, 'd-lost', 'resuming', 'env-replacement-pod')
  const at = '2026-12-01T10:01:00.000Z'
  expect(monitor.resolve('d-lost', { kind: 'moving', operationId: auto.operation_id!, at })).toBe(
    true
  )
  settleRemoteAttemptHere(db, 'd-lost', 'abandoned')
  setTaskMovePhase(db, 'task-1', auto.generation, 'starting')
  reserveRemotePlacement(db, {
    link: openRemoteRunLink(db, run.id, server('env-replacement-pod')),
    taskId: 'task-1',
    requestKey: auto.request_key!,
    retryOf: 'd-lost',
    retriesAttemptHere: true,
    creator: { kind: 'system' }
  })
  return { runtime, source, monitor, auto }
}

it('rolls back a lost worker re-placement whose start never answered, so another host takes it', () => {
  const { runtime, source, monitor, auto } = stuckAutoReplacement()
  failTaskMove(db, 'task-1', auto.generation, 'The server did not answer.', null)
  expect(() => takeMove(runtime, source, 'd-lost', 'resuming', 'env-vm-1')).toThrow(/may have run/)

  expect(rollBackStuckReplacement(runtime, 'd-lost', { inFlight: false, target: 'env-vm-1' })).toBe(
    true
  )

  expect(getRemotePlacement(db, 'task-1')).toBeUndefined()
  expect(monitor.getDispatchLease('d-lost')).toMatchObject({ state: 'lost', resolution: null })
  const explicit = takeMove(runtime, source, 'd-lost', 'resuming', 'env-vm-1')
  expect(explicit).toMatchObject({
    generation: 2,
    state: 'moving',
    phase: 'sealed',
    target: 'env-vm-1'
  })
})

it('rolls back a re-placement left resuming by a restarted process, so --lost can retarget it', () => {
  const { runtime, source } = stuckAutoReplacement()

  expect(rollBackStuckReplacement(runtime, 'd-lost', { inFlight: false, target: 'env-vm-1' })).toBe(
    true
  )

  expect(takeMove(runtime, source, 'd-lost', 'resuming', 'env-vm-1')).toMatchObject({
    generation: 2,
    state: 'moving',
    phase: 'sealed',
    target: 'env-vm-1'
  })
})
