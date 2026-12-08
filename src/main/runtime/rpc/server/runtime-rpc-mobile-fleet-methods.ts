import { MOBILE_HOST_UPDATE_RPC_METHODS } from './runtime-rpc-mobile-host-update-methods'

/** The Fleet screen's methods, run on the coordinator the phone is paired with; spread into the
 *  execution-host routes. Its actions check for a person (the app or the paired phone) themselves. */
const MOBILE_FLEET_RPC_METHODS = [
  'orchestration.fleetSnapshot',
  'orchestration.fleetEvents',
  'orchestration.fleetSubscribe',
  'orchestration.fleetRefresh',
  'orchestration.fleetHostMemory',
  // Read-only: the session header's host chip shows a server's class, labels and trust.
  'orchestration.hostList',
  'orchestration.fleetHostReclaimScan',
  'orchestration.fleetHostReclaimApply',
  'orchestration.fleetHostDrain',
  'orchestration.fleetHostUndrain',
  'orchestration.fleetHostAway',
  'orchestration.fleetWorkerMove',
  'orchestration.fleetWorkerMoveCancel',
  'orchestration.fleetPoolSuspendIdle',
  // Remote host vs fleet worker: a person turns a host into a worker; anyone may stop it.
  'orchestration.fleetHostUseAsWorker',
  'orchestration.fleetHostStopWorker',
  // Budgets and limits: a person may loosen them, the CLI and agents only tighten.
  'orchestration.hostSet',
  'orchestration.poolSet',
  'orchestration.projectLimitSet',
  // Worker join: links and joined workers; pools without the chart download (no file on a phone).
  'orchestration.workerJoinLinkCreate',
  'orchestration.workerJoinLinkList',
  'orchestration.workerJoinLinkRevoke',
  'orchestration.joinedWorkerList',
  'orchestration.joinedWorkerRemove',
  'orchestration.joinablePoolCreate',
  'orchestration.joinablePoolList',
  'orchestration.joinablePoolDelete',
  'orchestration.joinablePoolUpdate',
  'orchestration.joinablePoolInstallCommand',
  'orchestration.joinablePoolUpgradeCommand',
  // Move to computer: a workspace's or chat's one conversation to another paired computer.
  'orchestration.workerMoveTargets',
  'orchestration.chatMove'
]

/** Fleet and software-update routes both run on the computer the phone targets. */
export const MOBILE_FLEET_AND_HOST_UPDATE_RPC_METHODS = [
  ...MOBILE_FLEET_RPC_METHODS,
  ...MOBILE_HOST_UPDATE_RPC_METHODS
]
