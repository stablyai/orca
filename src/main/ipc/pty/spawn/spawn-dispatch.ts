import { executePtySpawn } from './spawn-execute'
import { prepareSavedPtyResume } from './spawn-resume'
import { spawnWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { listOfPty } from '../../../runtime/terminal/records/runtime-terminal-state-records'
import type {
  PtySpawnOperationState,
  PtySpawnExecutionFacts,
  SpawnAdapter
} from './spawn-operation-state'

export async function dispatchPtySpawn<State extends PtySpawnOperationState>(
  adapter: SpawnAdapter<State>
): Promise<PtySpawnExecutionFacts> {
  const ctx = adapter.state
  const {
    args,
    deps: { runtime }
  } = ctx
  const spawnTarget = spawnWorktreeTarget(
    args.worktreeId && physicalWorkspaceOf(args.worktreeId),
    args.connectionId
  )
  ctx.releaseWorktreeSpawn = runtime
    ? await runtime.parts.ptyHost.acquireWorktreeTerminalSpawn(spawnTarget, {
        refuseSleptWorktree: args.refuseSleptWorktree,
        ...(args.expectedCheckout
          ? {
              expectedCheckout: args.expectedCheckout,
              resolveExpectedCheckoutWorkspace: () =>
                spawnTarget
                  ? runtime.parts.catalog
                      .showManagedTerminalWorkspace(`id:${spawnTarget.id}`, spawnTarget.hostId)
                      .catch(() => null)
                  : Promise.resolve(null),
              onExpectedCheckoutConfirmed: (instanceId) => {
                ctx.confirmedCheckoutInstanceId = instanceId
              }
            }
          : {}),
        list: listOfPty(args),
        reattachSessionId: ctx.preAdoptedStablePane?.owner.ptyId ?? args.sessionId,
        requireAttachOnly: () => {
          ctx.spawnOptions = { ...ctx.spawnOptions, attachOnly: true }
        }
      })
    : undefined
  const facts = adapter.facts()
  const { sessionId } = facts
  if (args.sessionId) {
    adapter.adoption?.().validateAttach?.(args.sessionId)
  }
  const target = spawnWorktreeTarget(args.worktreeId, args.connectionId)
  const ownership = runtime?.parts.window.windowOwnership
  const workspace = target && workspaceIdentityOf(target.hostId, target.id)
  const minted = ctx.ownsNewIncarnation && !args.sessionId && !args.agentSessionCreateOperationId
  try {
    if (workspace && sessionId) {
      // Early provider output must reach the workspace's owner before registration.
      ownership?.bindPty(sessionId, workspace)
    }
    const chooseFresh = await prepareSavedPtyResume(ctx, facts)
    await executePtySpawn(ctx, facts, chooseFresh)
    return facts
  } finally {
    // A canceled start or a joined owner discards the provisional ID. Keep any actual provider result.
    if (
      minted &&
      workspace &&
      sessionId &&
      ctx.result.id !== sessionId &&
      ctx.rejectedRegistrationCandidate?.id !== sessionId &&
      ownership?.workspaceOfPty(sessionId) === workspace
    ) {
      ownership.unbindPty(sessionId)
    }
  }
}
