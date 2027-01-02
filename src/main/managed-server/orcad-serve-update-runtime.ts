// Plain-Node runtime entrypoint loaded by `orca serve --supervise` update helpers after electron-vite replaces out/main.
export { evaluateOrcadActivation } from './activation/orcad-activation-gate'
export {
  resolveOrcadActivationReadinessTimeout,
  withOrcadActivationLock
} from './activation/orcad-activation-lock'
export {
  ORCAD_ACTIVATION_FILENAME,
  withActivatedVersion
} from './activation/orcad-activation-record'
export { ORCAD_ACTIVATION_TRANSACTION_DIRNAME } from './activation/orcad-activation-transaction'
export { captureOrcadActivationSnapshot } from './activation/orcad-activation-snapshot-capture'
export {
  readOrcadCandidateProcess,
  orcadCandidateWasLastOwner,
  stopRecordedOrcadCandidate
} from './activation/orcad-foreground-candidate-process'
export { putTransactionIncumbentBack } from './activation/orcad-transaction-incumbent'
export {
  readOrcadActivationRecord,
  readOrcadActivationRecordStrict,
  writeOrcadActivationRecord
} from './activation/orcad-activation-record-store'
export {
  moveOrcadRecordToNode,
  noteOrcadBunFailure,
  readOrcadRuntimeFallbackState
} from './activation/orcad-runtime-fallback-store'
export { recoverInterruptedOrcadActivation } from './activation/orcad-activation-recovery'
export { writeOrcadActivationTransaction } from './activation/orcad-activation-transaction-store'
export {
  createOrcadActivationTransaction,
  withOrcadActivationCandidateProcess,
  withOrcadActivationCandidateReady,
  withOrcadActivationIncumbentStopped,
  withOrcadActivationSnapshot
} from './activation/orcad-activation-transaction-transitions'
export {
  initOrcadHeldFenceTokenFile,
  ORCAD_HELD_FENCE_TOKENS_FILE_NAME
} from './activation/orcad-held-fence-tokens'
export { orcadSnapshotPath, recoverOrcadIncumbent } from './activation/orcad-incumbent-recovery'
export { ORCAD_EXIT_CONFIGURATION } from '../orcad/serve-startup/orcad-configuration-exit'
export { ORCAD_SHUTDOWN_DEADLINE_MS } from '../orcad/host-lifecycle/managed-stop/orcad-stop-deadlines'
export { resolveOrcadSlotIdentity } from './activation/orcad-recovery-slot'
export { rollBackUnchangedOrcadActivation } from './activation/orcad-unchanged-state-rollback'
export { orcadSnapshotsRoot } from './host-state/orcad-snapshot-room'
export { execOrcadStateMutationOr } from './host-state/orcad-state-mutation-exec'
export {
  captureOrcadStateSnapshotCommand,
  orcadSnapshotDirName,
  parseOrcadSnapshotCapture
} from './host-state/orcad-state-snapshot'
export { orcadSnapshotFailureReason } from './host-state/orcad-state-snapshot-space'
export { createLocalOrcadHostTransport } from './install/orcad-local-host-transport'
export { readRemoteOrcadBuildHash } from './install/orcad-remote-build-hash'
export { gcOldOrcadVersions } from './install/cleanup/orcad-remote-gc'
export { orcadRemoteBaseDir } from './install/orcad-remote-windows-node'
export { acquireProfileStateMaintenance } from '../persistence/profile-state/access/profile-state-access'
export { ORCAD_INSTALL_MODEL, remoteInstallVersionDirRegex } from './install/remote-install-model'
export { gcRemoteNodeRuntimeStore } from './install/cleanup/remote-node-runtime-store-gc'
export {
  computeRemoteInstallDir,
  isRemoteInstallComplete
} from './install/remote-versioned-install'
export { getRemoteHostPlatform } from '../ssh/remote-host/ssh-remote-platform'
