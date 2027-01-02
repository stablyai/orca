import { triggerLocalWorktreePushTargetMaterialization } from '../../../runtime/terminal/launch/runtime-terminal-spawn-push-target-materialization'
import type { PtySpawnIpcArgs, PtySpawnIpcDeps } from '../spawn/spawn-types'

// GUI terminals can run Git before Orca sync; request deferred push-target setup on spawn and reattach (#17828).
export function triggerPtySpawnPushTargetMaterialization(
  deps: PtySpawnIpcDeps,
  args: PtySpawnIpcArgs
): Promise<void> | undefined {
  // An SSH pane's git runs on its host, not here.
  if (!args.worktreeId || !deps.store || args.connectionId) {
    return undefined
  }
  return triggerLocalWorktreePushTargetMaterialization(args.worktreeId, deps.store, {
    // Mounting a held pane's view (attach-only) starts nothing, so it is no user start either.
    wslUserStart: args.wslPassiveRestore !== true && args.attachOnlyView !== true
  })
}
