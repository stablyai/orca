import type { AgentSessionIdleConfirmation } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { ACP_UNKNOWN_WORK, acpRelayOpenWork } from '../process/acp-relay-work-markers'
import { isAcpReadySession, type AcpStructuredChild } from './children/acp-structured-child'

function ompHasUnknownBackgroundWork(session: AcpStructuredChild): boolean {
  const kept = session.connection.kept
  return (
    session.spec.agent === 'omp' &&
    ((session.lane?.translator.idleWork.size ?? 0) > 0 ||
      kept?.openWorkUntracked === true ||
      (kept?.openWork(ACP_UNKNOWN_WORK).length ?? 0) > 0)
  )
}

function unknownRelayWorkKey(session: AcpStructuredChild): 'subagent' | 'async' | null {
  const midTurn = session.turns?.running !== false || session.lane?.openTurnId !== null
  if (session.spec.agent === 'droid') {
    const translator = session.lane?.translator
    return midTurn ||
      translator?.subagents.anyStarted ||
      (session.connection.kept?.openWork(ACP_UNKNOWN_WORK).length ?? 0) > 0
      ? 'subagent'
      : null
  }
  if (session.spec.agent === 'omp') {
    return midTurn || ompHasUnknownBackgroundWork(session) ? 'async' : null
  }
  return null
}

/**
 * The open work a detached agent's idle stop counts. OMP's background jobs/services and Droid's
 * subagents can outlive their closed calls with no line the daemon reads, so once a session may
 * have started them (in this launch, while mid-turn at detach, or as an earlier launch said) they
 * are carried as work nothing ends. A turn the agent began itself has no end the daemon reads, so
 * its running calls count, each until its final status, as the open app keeps them running past
 * the turn's quiet end.
 */
export function acpChildRelayOpenWork(
  session: AcpStructuredChild | undefined
): Record<string, string[][]> | null {
  const translator = session?.lane?.translator
  if (!translator) {
    return null
  }
  const work = acpRelayOpenWork({
    tasks: [
      ...translator.backgroundTasks.runningIds,
      ...(translator.agentTurnCalls()?.ids() ?? [])
    ],
    subagents: translator.subagents.openIds
  })
  const unknownKey = unknownRelayWorkKey(session)
  return unknownKey ? { ...work, [ACP_UNKNOWN_WORK]: [[unknownKey]] } : work
}

/** See `StructuredAgentSessionAdapter.confirmIdle`. */
export function acpChildConfirmIdle(
  session: AcpStructuredChild | undefined
): Promise<AgentSessionIdleConfirmation> | undefined {
  if (
    !session ||
    session.ended ||
    session.journalClosed !== null ||
    session.connection.exited ||
    session.connection.closed
  ) {
    return undefined
  }
  // OMP background jobs/services can outlive their turn without sending ACP completion frames.
  if (ompHasUnknownBackgroundWork(session)) {
    return Promise.resolve('unknown')
  }
  // A call that outran its turn is hidden from child work, but stopping the agent can end it.
  const translator = session.lane?.translator
  return translator?.backgroundTasks.runningIds.some(translator.isSyntheticBackgroundTask) ||
    translator?.agentTurnCalls()?.running
    ? Promise.resolve('busy')
    : undefined
}

/** See `StructuredAgentSessionAdapter.keptLaunchOutgrown`; only a ready chat's kept agent answers. */
export async function acpChildKeptLaunchOutgrown(
  session: AcpStructuredChild | undefined,
  toolsOutdated: boolean,
  owesWork: () => Promise<boolean>
): Promise<boolean | 'pending' | undefined> {
  const kept = isAcpReadySession(session) ? session.connection.kept : null
  // OMP background work is invisible once its turn ends, so no tools refresh ends a kept agent
  // while unconfirmed background work may still be running.
  if (session && ompHasUnknownBackgroundWork(session)) {
    return kept ? false : undefined
  }
  // A kept agent waits for its replay only when a tools refresh could follow (one owing a fresh
  // agent, or the host's tools changed since launch) and it owes no work that would keep it.
  if (kept && (kept.freshOwed || toolsOutdated)) {
    if (await owesWork()) {
      return false
    }
    await kept.replaySettled()
    if (session && ompHasUnknownBackgroundWork(session)) {
      return false
    }
  }
  return kept?.launchOutgrown
}

/** Account key a running ACP child should match: forces a replacement at idle or next send once
 *  its shared server has been retired/drained (e.g. after drift repair on the same selected account). */
export function acpChildLaunchAccountKey(
  session: AcpStructuredChild | undefined,
  launchAccount?: { target(): string | null }
): string | null {
  const target = launchAccount?.target() ?? null
  if (target === null) {
    return null
  }
  return isAcpReadySession(session) &&
    (session.connection.sharedServerLoginInvalidated || session.loginInvalidated)
    ? `${target}\0retired`
    : target
}
