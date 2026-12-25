import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionLeaseStore } from '../host/structured-agent-session-lease-release'
import type { StructuredAgentSessionSinkBarrier } from '../journal-ingress/structured-agent-session-event-sink'
import type {
  StructuredAgentSessionLeftoverStore,
  StructuredAgentSessionLeftoverSettlementInput
} from './structured-agent-session-leftover-settlement'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionHostRuntimeState } from '../host/structured-agent-session-host-runtime-state'
import type { StructuredAgentSessionStartFlights } from '../startup/structured-agent-session-start-flight'
import type { StructuredAgentSessionStartupAttempts } from '../startup/structured-agent-session-startup-attempt'

export type StructuredAgentSessionChildExitSession = Pick<
  StructuredAgentSessionHostSession,
  'child' | 'lastEndedChild' | 'workChanged'
> & { journal: StructuredAgentSessionLeftoverSettlementInput['journal'] }

export type StructuredAgentSessionGenerationEnded = (
  sessionId: string,
  /** settled: the dead generation's leftovers are written. */
  options?: { restate?: boolean; settled?: boolean }
) => void

export type StructuredAgentSessionChildExitContext<
  TSession extends StructuredAgentSessionChildExitSession = StructuredAgentSessionHostSession
> = {
  store: StructuredAgentSessionLeaseStore & StructuredAgentSessionLeftoverStore
  sessions: Map<string, TSession>
  flushLifecycle: (sessionId: string) => Promise<StructuredAgentSessionSinkBarrier>
  publishStatus?: (sessionId: string) => void
  /** Re-derive current work and wake queue without requiring a row; restate rebaselines moved fences. */
  generationEnded: StructuredAgentSessionGenerationEnded
  providerDisconnected?: (sessionId: string) => void
  wakeDelivery?: (sessionId: string) => void
  startupAttempts?: Pick<StructuredAgentSessionStartupAttempts, 'childEnded' | 'ownsOpen'>
  /** Retain exits between background-start spawn and publication. */
  startFlights?: Pick<StructuredAgentSessionStartFlights, 'deferExit' | 'ownsChild'>
  abortBound?: (sessionId: string, failure?: SubmissionRejectionFact) => boolean
  serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
  now: () => number
  logger: StructuredAgentSessionLogger
  /** Failed-start handed-over sends settle like queued work because none ran. */
  holdUnrunSends?: (
    sessionId: string,
    fence: number,
    cause: 'chatClosed' | 'hostRestarted'
  ) => Promise<void>
  /** Takes back what the host told the agent in sends it never acknowledged. */
  unrunContext?: (
    sessionId: string
  ) => ((clientMessageIds: readonly string[]) => Promise<void>) | undefined
  /** Release sink/route now; absent defers cleanup to next attach. */
  route?: {
    runtimeState: Pick<StructuredAgentSessionHostRuntimeState, 'eventSinkFor' | 'discardEventSink'>
    acknowledgeRelease: (sessionId: string) => Promise<void> | void
  }
  onChildEnded?: (sessionId: string) => Promise<void>
  onWorkspaceChildExit?: (proof: {
    sessionId: string
    fence: number
    generation: string
    rootExited: boolean
    workloadExited: boolean
    deathEvidenceKind?: string | null
    outcomeLost?: boolean
    recordedAt?: number
  }) => void
}
