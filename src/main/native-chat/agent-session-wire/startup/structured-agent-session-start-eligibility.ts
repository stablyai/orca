// Read eligibility after ownership recovery commits so startup uses the resolver’s current lease.

import {
  isAgentSessionRefusalError,
  refuse,
  type AgentSessionWireRefusalCode
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRefusalDetailsByCode } from '../../../../shared/agent-session/failures/agent-session-refusal-details'
import { terminalOwnerRefusalMessage } from '../../../../shared/agent-session/lifecycle/leases/agent-session-legacy-handoff-lease'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import { effectiveHandoverExecutionOptions } from '../delivery/structured-agent-session-handover-dispatch'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'
import { hostCanStartRecord } from '../providers/structured-agent-session-provider-support'
import {
  structuredAgentSessionResumeOperationId,
  structuredAgentSessionResumeParams
} from '../recovery/structured-agent-session-resume-eligibility'

export async function structuredAgentSessionStartParams(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  startedFor: string | undefined
): Promise<
  | Extract<StructuredAgentSessionResumeOutcome, { ok: false }>
  | {
      ok: true
      params: NonNullable<ReturnType<typeof structuredAgentSessionResumeParams>>
      startupOptions?: Readonly<Record<string, string>>
    }
> {
  let record
  try {
    record = context.deps.store.requireWritableRecord(sessionId)
  } catch (error) {
    if (isAgentSessionRefusalError(error)) {
      return { ok: false, refusal: error.refusal }
    }
    throw error
  }
  if (!record) {
    return refusedStructuredAgentSessionStart(
      'agent_session_identity_required',
      { reason: 'recordMissing' },
      'No structured session exists by that id.'
    )
  }
  if (!hostCanStartRecord(context.deps, record)) {
    return refusedStructuredAgentSessionStart(
      'structured_agent_session_unsupported',
      { reason: 'hostUnsupported' },
      'This execution host cannot resume the requested structured agent session.'
    )
  }
  const params = structuredAgentSessionResumeParams(
    record,
    structuredAgentSessionResumeOperationId(context.now()),
    context.sessions.get(sessionId)?.lastEndedChild
  )
  if (!params) {
    return record.lease.unreconciled
      ? refusedStructuredAgentSessionStart(
          'execution_owner_reconciling',
          { reason: 'hostReconciling' },
          'This host has not yet adjudicated the session lease.'
        )
      : record.lease.claimStatus === 'conflicted'
        ? refusedStructuredAgentSessionStart(
            'agent_session_conflict',
            { reason: 'claimConflicted' },
            terminalOwnerRefusalMessage(record.lease)
          )
        : refusedStructuredAgentSessionStart(
            'agent_session_ownership_unknown',
            { reason: 'notResumable' },
            'The session lease is not one this host may resume.'
          )
  }
  const startedSubmission = startedFor
    ? await context.sessions.get(sessionId)?.journal.reads.submission(startedFor)
    : undefined
  // Pre-switch options captured on a targetless send belong to the outgoing harness, not the switched startup.
  const startupOptions = startedSubmission
    ? effectiveHandoverExecutionOptions(record, startedSubmission)
    : undefined
  return { ok: true, params, ...(startupOptions ? { startupOptions } : {}) }
}

export function refusedStructuredAgentSessionStart<C extends AgentSessionWireRefusalCode>(
  code: C,
  details: NoInfer<AgentSessionRefusalDetailsByCode[C]>,
  message: string
): Extract<StructuredAgentSessionResumeOutcome, { ok: false }> {
  return { ok: false, refusal: refuse(code, details, message) }
}
