import type { AgentSessionIdleConfirmation } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { ACP_UNKNOWN_WORK, acpRelayOpenWork } from '../process/acp-relay-work-markers'
import { isAcpReadySession, type AcpStructuredChild } from './children/acp-structured-child'
import type { AcpStructuredSession } from './acp-structured-session-contract'

/**
 * The open work a detached agent's idle stop counts. OMP's, like its open-app idle, is unknown.
 * So is Droid's once it may have started a subagent (in this launch, or as an earlier one said):
 * those outlive their closed calls with no line the daemon reads, so it is carried as work nothing
 * ends. A turn the agent began itself has no end the daemon reads, so its running calls count, each
 * until its final status, as the open app keeps them running past the turn's quiet end.
 */
export function acpChildRelayOpenWork(
  session: AcpStructuredChild | undefined
): Record<string, string[][]> | null {
  const translator = session?.lane?.translator
  if (!translator || session.spec.agent === 'omp') {
    return null
  }
  const work = acpRelayOpenWork({
    tasks: [
      ...translator.backgroundTasks.runningIds,
      ...(translator.agentTurnCalls()?.ids() ?? [])
    ],
    subagents: translator.subagents.openIds
  })
  const droidUnknown =
    session.spec.agent === 'droid' &&
    (session.turns?.running !== false ||
      session.lane?.openTurnId !== null ||
      translator.subagents.anyStarted ||
      (session.connection.kept?.openWork(ACP_UNKNOWN_WORK).length ?? 0) > 0)
  return droidUnknown ? { ...work, [ACP_UNKNOWN_WORK]: [['subagent']] } : work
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
  // OMP cannot prove that a finished parent has no background work or pending results.
  if (session.spec.agent === 'omp') {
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
  // OMP's background work is invisible here (above), so no tools refresh, this one or Orca's
  // ordinary comparison, ends its kept agent: it keeps the tools it has.
  if (session?.spec.agent === 'omp') {
    return kept ? false : undefined
  }
  // A kept agent waits for its replay only when a tools refresh could follow (one owing a fresh
  // agent, or the host's tools changed since launch) and it owes no work that would keep it.
  if (kept && (kept.freshOwed || toolsOutdated)) {
    if (await owesWork()) {
      return false
    }
    await kept.replaySettled()
  }
  return kept?.launchOutgrown
}

/** Account key a running ACP child should match: forces a replacement at idle or next send once
 *  its shared server has been retired/drained (e.g. after drift repair on the same selected account). */
export function acpChildLaunchAccountKey(
  session: AcpStructuredChild | undefined,
  launchAccount?: { target(sessionId?: string): string | null },
  sessionId?: string,
  pinnedAccountTarget?: string | null
): string | null {
  const target =
    pinnedAccountTarget !== undefined && pinnedAccountTarget !== null
      ? pinnedAccountTarget
      : (launchAccount?.target(sessionId) ?? null)
  if (target === null) {
    return null
  }
  return isAcpReadySession(session) && session.connection.sharedServerLoginInvalidated
    ? `${target}\0retired`
    : target
}

export function acpChildSteeringMode(
  session: AcpStructuredChild | undefined,
  isPreparingMail: (session: AcpStructuredSession) => boolean
): 'inject' | 'queue' {
  return isAcpReadySession(session) &&
    session.turns.running &&
    session.turns.steersMail &&
    !session.turns.holdsSteers &&
    !isPreparingMail(session)
    ? 'inject'
    : 'queue'
}

export function acpChildAcknowledgeRelease(
  sessions: Map<string, AcpStructuredChild>,
  pendingBackgroundWrites: Set<Promise<unknown>>,
  sessionId: string
): void {
  const s = sessions.get(sessionId)
  if (s?.ended) {
    const write = s.resumeCursorWrite
    if (write) {
      pendingBackgroundWrites.add(write)
      void write.finally(() => pendingBackgroundWrites.delete(write))
    }
    sessions.delete(sessionId)
  }
}

export function acpChildHoldsLiveProcess(
  sessions: Map<string, AcpStructuredChild>,
  sessionId: string,
  generation: string
): boolean {
  const session = sessions.get(sessionId)
  return session?.acquisitionGeneration === generation && !session.connection.exited
}
