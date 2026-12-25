import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionStopCause } from './structured-agent-session-stop-cause'
import type { StructuredAgentSessionEndedEvent } from '../providers/structured-agent-session-adapter'
import { isVerifiedCloseProcessTree } from '../../../bots/workspace-stop-proof'
import type {
  StructuredAgentSessionCloseObservation,
  WorkspaceChildExitProof,
  WorkspaceChildLifecycleHooks
} from './structured-agent-session-exit-observation'

export function classifyStartupExitClose(
  expected: boolean,
  exitedDuringStartup: boolean,
  close:
    | {
        cause?: StructuredAgentSessionStopCause
        failure?: SubmissionRejectionFact
        quit?: true
      }
    | undefined,
  exit: { failure?: SubmissionRejectionFact; startupUnanswered?: true },
  failure: SubmissionRejectionFact | undefined
) {
  const startClose = expected && exitedDuringStartup ? close?.cause : undefined
  const startFailure = expected
    ? startClose === 'host-stop'
      ? (exit.failure ?? close?.failure ?? agentSessionFailureFact('hostStopped'))
      : undefined
    : failure
  const unrunRejection =
    startClose === 'user-stop' ? agentSessionFailureFact('cancelled') : undefined
  const unrunHold =
    expected &&
    exit.startupUnanswered &&
    close?.cause !== 'host-stop' &&
    close?.cause !== 'user-stop' &&
    close?.cause !== 'context-clear'
      ? close?.quit
        ? ('hostRestarted' as const)
        : ('chatClosed' as const)
      : undefined
  return { startClose, startFailure, unrunRejection, unrunHold }
}

export function finalizeEndedProviderChild<TChild, TFailure>(
  context: {
    startupAttempts?: {
      childEnded(
        sessionId: string,
        child: TChild,
        info: { byOrca: boolean; failure?: TFailure; reason?: string | null }
      ): void
    }
    publishStatus?: (sessionId: string) => void
  },
  session: { child: TChild | null; workChanged?: () => void },
  sessionId: string,
  child: TChild,
  expected: boolean,
  close: { reason?: string | null } | undefined,
  closeFailure: TFailure | undefined,
  exitReason: string | null
): void {
  context.startupAttempts?.childEnded(sessionId, child, {
    byOrca: expected || !!close,
    ...(closeFailure ? { failure: closeFailure, reason: close?.reason ?? exitReason } : {})
  })
  if (session.child === child) {
    session.child = null
    session.workChanged?.()
  }
  context.publishStatus?.(sessionId)
}

export function reportWorkspaceChildExit(
  callback: WorkspaceChildLifecycleHooks['onWorkspaceChildExit'],
  proof: Omit<WorkspaceChildExitProof, 'generation'> & { generation?: string | null }
): void {
  if (!callback || !proof.generation) {
    return
  }
  callback({ ...proof, generation: proof.generation })
}

export function reportEndedWorkspaceChildExit(
  callback: WorkspaceChildLifecycleHooks['onWorkspaceChildExit'],
  event: StructuredAgentSessionEndedEvent,
  now: number
): void {
  if (!isVerifiedCloseProcessTree(event)) {
    return
  }
  reportWorkspaceChildExit(callback, {
    sessionId: event.sessionId,
    fence: event.fence,
    generation: event.acquisitionGeneration,
    rootExited: !event.deathEvidenceKind && !event.outcomeLost,
    workloadExited: true,
    deathEvidenceKind: event.deathEvidenceKind ?? null,
    outcomeLost: Boolean(event.outcomeLost),
    recordedAt: event.observedAt ?? now
  })
}

export function verifyAndReportWorkspaceChildExit(
  callback: WorkspaceChildLifecycleHooks['onWorkspaceChildExit'],
  sessionId: string,
  child: { fence: number; generation?: string | null },
  exit: { deathEvidenceKind?: string | null },
  observation: { close?: StructuredAgentSessionCloseObservation } | undefined,
  outcomeLost: boolean,
  observedAt: number
): boolean {
  const workloadExited = isVerifiedCloseProcessTree(observation?.close)
  reportWorkspaceChildExit(callback, {
    sessionId,
    fence: child.fence,
    generation: child.generation,
    rootExited: !exit.deathEvidenceKind && !outcomeLost,
    workloadExited,
    deathEvidenceKind: exit.deathEvidenceKind ?? null,
    outcomeLost,
    recordedAt: observedAt
  })
  return workloadExited
}

export function buildWorkspaceProviderChildEnd<TFailure, TDeath extends string>(
  callback: WorkspaceChildLifecycleHooks['onWorkspaceChildExit'],
  sessionId: string,
  child: { fence: number; generation: string | null },
  expected: boolean,
  close:
    | {
        cause?: StructuredAgentSessionStopCause
        reason?: string | null
        requestedAt: AgentJournalCursor
      }
    | undefined,
  exit: {
    reason: string | null
    endedBeforeAcquire?: true
    deathEvidenceKind?: TDeath
  },
  startFailure: TFailure | undefined,
  exitedDuringStartup: boolean,
  observation: { close?: StructuredAgentSessionCloseObservation } | undefined,
  outcomeLost: boolean,
  observedAt: number
) {
  const workloadExited = verifyAndReportWorkspaceChildExit(
    callback,
    sessionId,
    child,
    exit,
    observation,
    outcomeLost,
    observedAt
  )
  return {
    generation: child.generation,
    fence: child.fence,
    cause: expected ? (close?.cause ?? ('evict' as const)) : ('exit' as const),
    reason: expected ? (close?.reason ?? null) : exit.reason,
    ...(startFailure ? { failure: startFailure } : {}),
    duringStartup: exitedDuringStartup,
    ...(exit.endedBeforeAcquire ? { endedBeforeAcquire: true as const } : {}),
    rootGone: true as const,
    workloadExited,
    observedAt,
    ...(exit.deathEvidenceKind ? { deathEvidenceKind: exit.deathEvidenceKind } : {}),
    ...(outcomeLost ? { outcomeLost: true as const } : {}),
    ...(expected && close ? { endedAt: close.requestedAt } : {})
  }
}
