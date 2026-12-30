import { SessionNotFoundError } from '../../../daemon/protocol/daemon-errors'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { PtySpawnOperationState } from './spawn-operation-state'

/** An offline project's session can end after it was admitted; that start must not open a new shell. */
export async function spawnAdmittedStart(
  ctx: Pick<
    PtySpawnOperationState,
    'provider' | 'spawnOptions' | 'startAdmission' | 'providerReached' | 'providerSpawnRequested'
  >
): Promise<PtySpawnResult> {
  const { startAdmission } = ctx
  if (!startAdmission || startAdmission === 'live-session') {
    return ctx.provider.spawn(ctx.spawnOptions)
  }
  // A claim whose agent still runs was joined before this point.
  if (!ctx.spawnOptions.agentSessionEnsure) {
    ctx.spawnOptions = { ...ctx.spawnOptions, attachOnly: true }
    try {
      return await ctx.provider.spawn(ctx.spawnOptions)
    } catch (error) {
      if (!(error instanceof SessionNotFoundError)) {
        throw error
      }
    }
  }
  // Nothing ran, so the pane keeps its binding to the saved text.
  ctx.providerReached = undefined
  ctx.providerSpawnRequested = undefined
  throw startAdmission.elseRefuse
}
