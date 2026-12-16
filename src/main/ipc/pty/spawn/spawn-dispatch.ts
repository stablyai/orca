import { executePtySpawn } from './spawn-execute'
import { prepareSavedPtyResume } from './spawn-resume'
import { spawnWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { listOfPty } from '../../../runtime/terminal/records/runtime-terminal-state-records'
import type {
  PtySpawnOperationState,
  PtySpawnExecutionFacts,
  SpawnAdapter
} from './spawn-operation-state'
import { LocalPtyProviderChangedError } from '../provider/local-startup-promises'

export async function dispatchPtySpawn<State extends PtySpawnOperationState>(
  adapter: SpawnAdapter<State>
): Promise<PtySpawnExecutionFacts> {
  const ctx = adapter.state
  const {
    args,
    deps: { runtime }
  } = ctx
  const acquire = runtime?.acquireWorktreeTerminalSpawn
  ctx.releaseWorktreeSpawn = acquire
    ? await acquire.call(
        runtime,
        spawnWorktreeTarget(
          args.worktreeId && physicalWorkspaceOf(args.worktreeId),
          args.connectionId
        ),
        {
          refuseSleptWorktree: args.refuseSleptWorktree,
          list: listOfPty(args),
          reattachSessionId: ctx.preAdoptedStablePane?.owner.ptyId ?? args.sessionId,
          requireAttachOnly: () => {
            ctx.spawnOptions = { ...ctx.spawnOptions, attachOnly: true }
          }
        }
      )
    : undefined
  const facts = adapter.facts()
  const { sessionId } = facts
  if (args.sessionId) {
    adapter.adoption?.().validateAttach?.(args.sessionId)
  }
  const target = spawnWorktreeTarget(args.worktreeId, args.connectionId)
  const ownership = runtime?.windowOwnership
  const workspace = target && workspaceIdentityOf(target.hostId, target.id)
  if (workspace && sessionId) {
    // Early provider output must reach the workspace's owner before registration.
    ownership?.bindPty(sessionId, workspace)
  }
  try {
    const chooseFresh = await prepareSavedPtyResume(ctx, facts)
    await executePtySpawn(ctx, facts, chooseFresh)
    return facts
  } catch (error) {
    // The next provider mints a different ID. Caller and idempotent operation IDs survive retries.
    if (
      error instanceof LocalPtyProviderChangedError &&
      workspace &&
      sessionId &&
      ctx.ownsNewIncarnation &&
      !args.sessionId &&
      !args.agentSessionCreateOperationId &&
      ownership?.workspaceOfPty(sessionId) === workspace
    ) {
      ownership.unbindPty(sessionId)
    }
    throw error
  }
}
