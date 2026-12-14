import type { AccountsSnapshot } from '../../agent-session/environment/runtime-account-services'
import type {
  FleetHostWorker,
  FleetWorkerAccount
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { isWorkerAccountAgent } from '../../../../shared/orchestration/worker-accounts/worker-account-grant'
import { getCredentialGateway } from '../../../credential-gateway/credential-gateway-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import { getRemoteDispatch } from '../db/remote-owned/remote-dispatch-records'
import { grantIdFor } from '../worker-accounts/worker-account-grant-send'
import { allWorkerAccountHandoutGrantIds } from '../worker-accounts/worker-account-handouts'
import {
  otherWorkerAccountWithRoom,
  selectedWorkerAccountId,
  workerAccountName
} from '../worker-accounts/worker-account-room'

/** The gateway grants one remote worker ran on: its start's, then each switch's. */
export function workerGatewayGrantIds(db: OrchestrationDb, dispatchId: string): string[] {
  const dispatch = getRemoteDispatch(db, dispatchId)
  return dispatch
    ? allWorkerAccountHandoutGrantIds(db, dispatch.conversation_id, dispatchId, (key) => [
        grantIdFor(key)
      ])
    : []
}

/** The coordinator account a worker on another host uses now, read from its live gateway launch. */
export function fleetWorkerAccount(
  db: OrchestrationDb,
  snapshot: AccountsSnapshot,
  dispatchId: string,
  now: number = Date.now()
): FleetWorkerAccount | undefined {
  const gateway = getCredentialGateway()
  const grantIds = gateway ? workerGatewayGrantIds(db, dispatchId) : []
  const launch = grantIds.length > 0 ? gateway?.tokens.launchesOfGrants(grantIds)[0] : undefined
  if (!launch || !isWorkerAccountAgent(launch.agent)) {
    return undefined
  }
  const agent = launch.agent
  const limited =
    launch.limitedUntil !== undefined && (launch.limitedUntil === null || launch.limitedUntil > now)
  return {
    ...workerAccountName(snapshot, agent, launch.accountId),
    agent,
    followsSelected: launch.followsSelected === true,
    offSelected: selectedWorkerAccountId(snapshot, agent) !== launch.accountId,
    ...(limited
      ? {
          limitedUntil: launch.limitedUntil ?? null,
          continueOn: otherWorkerAccountWithRoom(snapshot, agent, launch.accountId)
        }
      : {})
  }
}

export function withFleetWorkerAccounts(
  db: OrchestrationDb,
  snapshot: AccountsSnapshot | null,
  workers: FleetHostWorker[]
): FleetHostWorker[] {
  if (!snapshot) {
    return workers
  }
  return workers.map((worker) => {
    const account = fleetWorkerAccount(db, snapshot, worker.dispatchId)
    return account ? { ...worker, account } : worker
  })
}
