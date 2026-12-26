import { MOBILE_HOST_UPDATE_RPC_METHODS } from './runtime-rpc-mobile-host-update-methods'

/** The Fleet screen's methods, run on the coordinator the phone is paired with; spread into the
 *  execution-host routes. Its actions check for a person (the app or the paired phone) themselves. */
const MOBILE_FLEET_RPC_METHODS = [
  'orchestration.fleetSnapshot',
  'orchestration.fleetEvents',
  'orchestration.fleetHistory',
  'orchestration.fleetSubscribe',
  'orchestration.fleetRefresh',
  'orchestration.fleetHostMemory',
  'orchestration.fleetHostResourceHistory',
  // Read-only: the session header's host chip shows a server's class, labels and trust.
  'orchestration.hostList',
  // Read-only: the bot and automation editors' "Runs on" choices.
  'orchestration.runsOnChoices',
  'orchestration.fleetHostReclaimScan',
  'orchestration.fleetHostReclaimApply',
  'orchestration.fleetHostDrain',
  'orchestration.fleetHostUndrain',
  'orchestration.fleetHostAway',
  'orchestration.fleetWorkerMove',
  'orchestration.fleetWorkerMoveCancel',
  'orchestration.fleetWorkerContinueOn',
  'orchestration.fleetPoolSuspendIdle',
  // Remote host vs fleet worker: a person turns a host into a worker; anyone may stop it.
  'orchestration.fleetHostUseAsWorker',
  'orchestration.fleetHostStopWorker',
  // Budgets and limits: a person may loosen them, the CLI and agents only tighten.
  'orchestration.hostSet',
  'orchestration.poolSet',
  'orchestration.projectLimitSet',
  // A host that is gone: the person removes it (refused while live or, without force, busy).
  'orchestration.hostRemove',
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
  // Move to computer: a whole workspace, or one chat, to another paired computer.
  'orchestration.workerMoveTargets',
  'orchestration.chatMove',
  'orchestration.workspaceMove',
  // A chat's Workers sheet: move a worker, or start one (here or in a pool) as the chat.
  'orchestration.workerMove',
  'orchestration.chatWorkerStart'
] as const

/** Fleet and software-update routes both run on the computer the phone targets. */
export const MOBILE_FLEET_AND_HOST_UPDATE_RPC_METHODS = [
  ...MOBILE_FLEET_RPC_METHODS,
  ...MOBILE_HOST_UPDATE_RPC_METHODS
] as const
