export { readCheckoutRootState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
export { tryRemoveRuntimeStaleWorktreeRegistration } from '../catalog/stale-worktree-registration-preflight'
export {
  resolveWorktreeRemovalMetadata,
  resolveWorktreeRemovalRepoOwner
} from '../../../workspaces/removal/worktree-removal-repo-owner'
export {
  finishAcceptedWorktreeRemoval,
  waitForWorktreeRemovalAcceptance
} from '../../../workspaces/removal/worktree-background-removal'
export {
  resolveWorktreeRemovalHome,
  resolveWorktreeRemovalRoute
} from '../../../workspaces/removal/worktree-removal-execution-host-route'
export { listWorktreesOnRemovalRoute } from './worktree-removal-route-listing'
export { authorizeUnregisteredWindowsRemoval } from '../../../git/worktrees/removal/windows-worktree-removal'
export { findRegisteredWorktreeReleasingDiedAddLock } from '../../../workspaces/removal/died-worktree-add-lock'
export { removeRuntimeUnregisteredWorktree } from './runtime-unregistered-worktree-removal'
export { removeStaleLocalWorktreeRegistration } from '../../../workspaces/removal/local-worktree-removal-recovery'
export {
  clearFailedWorktreeRemovalRecord,
  failedWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'
export { cleanupUnusedWorktreePushTargetRemote } from '../../../ipc/worktrees/worktree-remote'
export { archiveMarkStep } from '../archive/workspace-archive-checkout'
export {
  assertRuntimeWorktreeRemovalRepoUnchanged,
  assertRuntimeWorktreeRemovalTargetUnchanged
} from './runtime-worktree-removal-target'
export {
  buildLiveSessionsRemovalChecks,
  callerExclusionForRemoval
} from './live-sessions-removal-guard'
export { removeOrphanOrFolderWorktree } from './workspace-registration-removal'
export { removeRuntimeRegisteredLocalWorktree } from './runtime-registered-local-worktree-removal'
export {
  assertWslMoveWorkspaceWritable,
  isWslMoveSourceHost
} from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
export { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'
