import type { PendingDaemonSpawnOperation } from './daemon-pty-adapter-options'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { DaemonPtySessionExits } from './daemon-pty-session-exits'
import type { DaemonPtySessions } from './daemon-pty-sessions'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'

type PendingSpawnsParts = {
  sessions: Pick<DaemonPtySessions, 'hostLost' | 'incarnations' | 'undecidedExits'>
  exits: Pick<DaemonPtySessionExits, 'clearExitedSessionState'>
}

/** Spawns still waiting for their reply, and the exits that arrive before it. */
export class DaemonPtyPendingSpawns {
  private readonly bySessionId = new Map<string, Set<PendingDaemonSpawnOperation>>()
  /** A claimed spawn can be answered with any session, so it hears every exit. */
  private readonly claims = new Set<PendingDaemonSpawnOperation>()

  constructor(private readonly parts: PendingSpawnsParts) {}

  open(sessionId: string, claimsAgentSession: boolean): PendingDaemonSpawnOperation {
    const operation: PendingDaemonSpawnOperation = {
      exitsBySessionId: new Map(),
      ignoredExitIncarnationIds: new Set<string>(),
      ignoreNextExit: false
    }
    const operations = this.bySessionId.get(sessionId) ?? new Set()
    operations.add(operation)
    this.bySessionId.set(sessionId, operations)
    if (claimsAgentSession) {
      this.claims.add(operation)
    }
    return operation
  }

  close(sessionId: string, operation: PendingDaemonSpawnOperation): void {
    this.claims.delete(operation)
    const operations = this.bySessionId.get(sessionId)
    operations?.delete(operation)
    if (operations?.size === 0) {
      this.bySessionId.delete(sessionId)
    }
  }

  noteExit(sessionId: string, exit: Omit<DaemonPtyRouterExitEvent, 'id'>): void {
    const pendingOperations = new Set([...(this.bySessionId.get(sessionId) ?? []), ...this.claims])
    for (const operation of pendingOperations) {
      if (operation.ignoreNextExit) {
        operation.ignoreNextExit = false
        continue
      }
      const exits = operation.exitsBySessionId.get(sessionId) ?? []
      exits.push(exit)
      operation.exitsBySessionId.set(sessionId, exits)
    }
  }

  resultForExitBeforeSpawnReply(
    sessionId: string,
    result: CreateOrAttachResult,
    operation: PendingDaemonSpawnOperation
  ): PtySpawnResult | null {
    const knownIncarnationId = this.parts.sessions.incarnations.get(sessionId)
    const matchingExit = (operation.exitsBySessionId.get(sessionId) ?? []).find(
      (exit) =>
        !(exit.incarnationId && operation.ignoredExitIncarnationIds.has(exit.incarnationId)) &&
        ((exit.incarnationId === undefined &&
          result.incarnationId === undefined &&
          knownIncarnationId === undefined) ||
          (exit.incarnationId !== undefined &&
            result.incarnationId !== undefined &&
            exit.incarnationId === result.incarnationId))
    )
    if (!matchingExit) {
      return null
    }
    if (result.incarnationId) {
      this.parts.sessions.incarnations.set(sessionId, result.incarnationId)
    }
    // An exit whose host is still being asked clears its session once that is known.
    if (this.parts.sessions.undecidedExits.get(sessionId) !== matchingExit) {
      this.parts.exits.clearExitedSessionState(sessionId, matchingExit.code, result.incarnationId, {
        closeHistory: !this.parts.sessions.hostLost.has(sessionId)
      })
    }
    // Exit can beat control or recovery work; return its proof without republishing dead session state.
    const exitedResult: PtySpawnResult = {
      id: sessionId,
      exitedBeforeSpawnReply: true,
      ...(matchingExit.cause ? { exitCause: matchingExit.cause } : {}),
      ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
      ...(result.agentSessionEnsure ? { agentSessionEnsure: result.agentSessionEnsure } : {}),
      ...(!result.isNew ? { isReattach: true } : {})
    }
    return exitedResult
  }
}
