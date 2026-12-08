// Only queued work or provider operations start children. Run waits outside serialization;
// fence each state commit so concurrent sends remain immediately acceptable.

import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  deferBotInstructionRetirement,
  instructionBindingNeedsAcquisition
} from './structured-agent-session-instruction-recovery'
import type {
  SubmissionRejectionFact,
  ProviderDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionArgumentProblem } from '../../../../shared/agent-session/failures/agent-session-argument-problem'
import { argumentProblemOf } from '../../agent-launch/structured-agent-arguments-error'
import {
  agentSessionRefusalFromReference,
  isAgentSessionRefusalError,
  readAgentSessionRefusalReference,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import { attachStructuredAgentSessionForStart } from '../acquisition/structured-agent-session-attach-orchestration'
import type { StructuredAgentSessionAttachLock } from '../acquisition/structured-agent-session-attach-lock'
import {
  failedStructuredAgentSessionStart,
  registerStructuredAgentSessionStart,
  structuredAgentSessionStartStillQueued
} from './structured-agent-session-start-attempts'
import {
  provenAgentSessionStartFailure,
  retryableAgentSessionAcquisition,
  type AgentSessionStartReplayKey
} from './structured-agent-session-start-failure'
import { agentCliInstallationProblemOf } from '../../agent-launch/agent-cli-installation-error'
import { failedCreateRefusal } from '../acquisition/structured-agent-session-failed-create-refusal'
import { isLaunchAccountFenced } from '../providers/structured-agent-session-adapter-errors'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { startFailureDiagnosticOf } from './structured-agent-session-failure-text'
import {
  joinClosingStructuredAgentSessionChild,
  releaseLeaseOfEndedStructuredAgentSessionChild
} from '../termination/structured-agent-session-child-close'

import {
  refusedStructuredAgentSessionStart,
  structuredAgentSessionStartParams
} from './structured-agent-session-start-eligibility'

/** Preserve attach refusal verdicts so callers distinguish recovery in progress from permanent loss. */
export type StructuredAgentSessionResumeOutcome =
  | { ok: true }
  | {
      ok: false
      refusal: AgentSessionWireRefusal
      /** Provider diagnostic is host-only, never part of the refusal. */
      diagnostic?: ProviderDiagnostic
      /** Host cancellation must not fail work the start was serving. */
      aborted?: true
      /** Startup silence/ceiling expiry means Orca stopped the start. */
      expired?: true
      argumentProblem?: AgentSessionArgumentProblem
      retry?: boolean
      /** The verdict's single-use allowance: a send's start replays it once at most. */
      replayOnce?: AgentSessionStartReplayKey
      /** A replayed start's launch resolved to another account than its replay was allowed for. */
      accountFenced?: true
      failure?: SubmissionRejectionFact
      startKey?: string | null
    }

const AGENT_START_CALLER_KEY = 'trusted-local:agent-start'

export type StructuredAgentSessionStartClaim = {
  outcome: Promise<StructuredAgentSessionResumeOutcome>
}

/** Claim under the ordered decision; wait outside its lane. */
export async function claimStructuredAgentSessionAgent(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  startedFor?: string,
  retireInstructionBinding?: true,
  telemetryCallerKey?: string
): Promise<StructuredAgentSessionStartClaim> {
  try {
    context.deps.store.requireWritableRecord(sessionId)
  } catch (error) {
    if (isAgentSessionRefusalError(error)) {
      return { outcome: Promise.resolve({ ok: false, refusal: error.refusal }) }
    }
    throw error
  }
  const session = context.sessions.get(sessionId)
  if (!(await structuredAgentSessionStartStillQueued(session, startedFor))) {
    return { outcome: Promise.resolve({ ...failedStructuredAgentSessionStart(), aborted: true }) }
  }
  const child = context.sessions.get(sessionId)?.child
  const flight = context.runtimeState.startFlights.get(sessionId)
  if (flight) {
    return { outcome: flight.outcome }
  }
  if (child && !child.close && !retireInstructionBinding) {
    return { outcome: Promise.resolve({ ok: true }) }
  }
  return {
    outcome: registerStructuredAgentSessionStart(
      context,
      sessionId,
      startedFor,
      (lock, attemptId, accountFence) =>
        runStart(
          context,
          sessionId,
          startedFor,
          lock,
          attemptId,
          telemetryCallerKey,
          accountFence,
          retireInstructionBinding
        )
    )
  }
}

export async function startStructuredAgentSessionAgent(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  startedFor?: string
): Promise<StructuredAgentSessionResumeOutcome> {
  const claim = await context.serialize(sessionId, async () =>
    claimStructuredAgentSessionAgent(context, sessionId, startedFor)
  )
  return claim.outcome
}

export function startStructuredAgentSessionAgentForOperation(
  context: StructuredAgentSessionAttachContext,
  sessionId: string
): Promise<StructuredAgentSessionResumeOutcome> {
  return context
    .serialize(sessionId, async () => claimOperationStart(context, sessionId))
    .then((claim) => claim.outcome)
}

export async function claimOperationStart(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  telemetryCallerKey?: string
): Promise<StructuredAgentSessionStartClaim> {
  const claim = await claimStructuredAgentSessionAgent(
    context,
    sessionId,
    undefined,
    undefined,
    telemetryCallerKey
  )
  return {
    outcome: claim.outcome.catch((error: unknown) => {
      context.deps.logger.warn('starting the agent for an operation failed', {
        scope: 'operation-agent-start',
        sessionId,
        error
      })
      return failedStructuredAgentSessionStart()
    })
  }
}

async function runStart(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  startedFor: string | undefined,
  lock: StructuredAgentSessionAttachLock,
  attemptId: string,
  telemetryCallerKey?: string,
  accountFence?: AgentSessionAccountHome,
  retireInstructionBinding?: true
): Promise<StructuredAgentSessionResumeOutcome> {
  if (retireInstructionBinding) {
    await lock.commit(async () => {
      const session = context.sessions.get(sessionId)
      if (instructionBindingNeedsAcquisition(context.deps, sessionId, session?.child)) {
        deferBotInstructionRetirement(context.deps, sessionId, session)
      }
    })
  }
  // Never start beside a closing child; unverifiable exit refuses the restart.
  const closed = await joinClosingStructuredAgentSessionChild(context, sessionId, lock)
  if (!closed.ok) {
    const record = context.deps.store.getRecord(sessionId)
    const pending =
      record?.instructionPolicy?.state === 'pending' ||
      (record?.provider === 'codex' &&
        context.deps.isBotHome?.(record.location.workspaceId) === true)
    return pending
      ? {
          ...closed,
          failure: agentSessionFailureFact('startFailed', {
            instructionRecovery: 'pending',
            neverReachedAgent: true
          })
        }
      : closed
  }
  const callerKey = AGENT_START_CALLER_KEY
  // Read eligibility only after lease adjudication/recovery; each commits against its probed owner.
  const unreconciled = await lock.wait(context.reconcileLeases(sessionId))
  if (unreconciled) {
    return { ok: false, refusal: unreconciled }
  }
  await lock.wait(context.runtimeState.resolveRecovery(sessionId))
  const eligible = await lock.commit(async () => {
    // Re-derive release from this host’s exit proof when wind-down could not persist it.
    await releaseLeaseOfEndedStructuredAgentSessionChild(context, sessionId)
    return structuredAgentSessionStartParams(context, sessionId, startedFor)
  })
  if (!eligible.ok) {
    return eligible
  }
  const { params, startupOptions } = eligible
  let attached: AgentSessionMutationResult<AgentSessionAttachResult>
  let acquisitionError: unknown
  let aborted = false
  let expired = false
  let published = false
  try {
    attached = await attachStructuredAgentSessionForStart(context, callerKey, params, {
      lock,
      startupAttemptId: attemptId,
      ...(telemetryCallerKey ? { telemetryCallerKey } : {}),
      ...(startedFor === undefined ? {} : { startedFor }),
      ...(startupOptions ? { startupOptions } : {}),
      ...(accountFence ? { accountFence } : {}),
      onAcquisitionFailed: (error) => {
        acquisitionError = error
      },
      onAborted: () => {
        aborted = true
      },
      onStartupExpired: () => {
        expired = true
      },
      onPublished: () => {
        published = true
      }
    })
  } catch (error) {
    // Attach records refusal before rethrowing; only unrecorded errors remain caller faults.
    const settled = settledResumeRefusal(
      context,
      callerKey,
      params.envelope.clientOperationId,
      sessionId,
      error
    )
    if (settled) {
      return structuredAgentSessionStartRefused(settled.refusal, error, { aborted, expired })
    }
    throw error
  }
  if (!attached.ok) {
    return structuredAgentSessionStartRefused(attached.refusal, acquisitionError, {
      aborted,
      expired
    })
  }
  return published
    ? { ok: true }
    : refusedStructuredAgentSessionStart(
        'agent_session_ownership_unknown',
        { reason: 'noProviderChild' },
        'The session attached without a provider child to write to.'
      )
}

/** A failed attach as the start's outcome: the adapter's verdict, and its replay key, only where
 *  the refusal reports that verdict. */
export function structuredAgentSessionStartRefused(
  refusal: AgentSessionWireRefusal,
  error: unknown,
  { aborted, expired }: { aborted: boolean; expired: boolean }
): StructuredAgentSessionResumeOutcome {
  const diagnostic = startFailureDiagnosticOf(error)
  const argumentProblem = argumentProblemOf(error)
  const failure =
    !aborted &&
    !expired &&
    !argumentProblem &&
    !agentCliInstallationProblemOf(error) &&
    refusal.code === 'agent_session_operation_invalid' &&
    (refusal.details?.reason === undefined ||
      refusal.details.reason === 'attachFailed' ||
      refusal.details.reason === 'providerStartFailed') &&
    Object.keys(refusal.details ?? {}).every((key) => key === 'reason' || key === 'ownerVerdict')
      ? provenAgentSessionStartFailure(error)
      : undefined
  const retry = retryableAgentSessionAcquisition(error)
  // Only a verdict this refusal reports, on an acquisition that may run again, carries its key:
  // one that cannot run again ends as its own answer, never as a replay its exit refused.
  const replayOnce = retry ? failure?.replayOnce : undefined
  return {
    ok: false,
    refusal,
    ...(diagnostic ? { diagnostic } : {}),
    ...(aborted ? { aborted: true as const } : {}),
    ...(expired ? { expired: true as const } : {}),
    ...(argumentProblem ? { argumentProblem } : {}),
    ...(failure ? { failure: failure.fact } : {}),
    ...(replayOnce === undefined ? {} : { replayOnce }),
    ...(isLaunchAccountFenced(error) ? { accountFenced: true as const } : {}),
    retry
  }
}

function settledResumeRefusal(
  context: Pick<StructuredAgentSessionAttachContext, 'deps'>,
  callerKey: string,
  operationId: string,
  sessionId: string,
  error: unknown
): { ok: false; refusal: AgentSessionWireRefusal } | null {
  const outcome = context.deps.store.getOperationRow(callerKey, operationId)?.outcome
  const reference =
    outcome?.status === 'failed'
      ? readAgentSessionRefusalReference({ code: outcome.code, details: outcome.details })
      : undefined
  if (outcome?.status !== 'failed' || !reference) {
    return null
  }
  return failedCreateRefusal(
    agentSessionRefusalFromReference(
      reference,
      outcome.message ?? (error instanceof Error ? error.message : String(error))
    ),
    outcome.status,
    context.deps.store.getRecord(sessionId)
  )
}
