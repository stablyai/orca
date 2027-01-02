import { listLiveDaemonPtyIds } from '../../../daemon/providers/lifecycle/daemon-provider-state'
import {
  SessionNotFoundError,
  TerminalSessionOwnerUnverifiedError
} from '../../../daemon/protocol/daemon-errors'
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
  try {
    // A claim whose agent still runs was joined before this point.
    if (ctx.spawnOptions.agentSessionEnsure) {
      throw startAdmission.elseRefuse
    }
    ctx.spawnOptions = { ...ctx.spawnOptions, attachOnly: true }
    return await ctx.provider.spawn(ctx.spawnOptions)
  } catch (error) {
    // An attach starts nothing, so the pane keeps its binding to the terminal or its saved text.
    ctx.providerReached = undefined
    ctx.providerSpawnRequested = undefined
    if (await hasSessionEnded(error, ctx.spawnOptions.sessionId)) {
      throw startAdmission.elseRefuse
    }
    throw error instanceof TerminalSessionOwnerUnverifiedError
      ? new Error('terminal_pane_owner_unverified')
      : error
  }
}

/** With several daemons, a session that ends mid-attach reads as unverified; ask them all again. */
async function hasSessionEnded(error: unknown, sessionId: string | undefined): Promise<boolean> {
  if (!(error instanceof TerminalSessionOwnerUnverifiedError) || !sessionId) {
    return error instanceof SessionNotFoundError
  }
  const live = await listLiveDaemonPtyIds([sessionId]).catch(() => null)
  return live !== null && !live.includes(sessionId)
}
