import {
  KeptProviderRelayPreSpawnRefusalError,
  keptProviderRelayUnreachableWithin
} from '../../../provider-relay/provider-relay-kept-rebind'
import {
  isAgentSessionWireRefusalCode,
  refuse,
  refuseUnclassified,
  withAgentSessionRefusalFacts,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionRefusalDetailsByCode } from '../../../../shared/agent-session/failures/agent-session-refusal-details'
import type {
  AgentSessionOperationOutcome,
  AgentSessionOperationRow
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import { agentSessionLeaseOwnerVerdict } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAcquisitionExitProof } from '../../../runtime/agent-session/ownership/agent-session-acquisition-failure-settlement'
import '../providers/structured-agent-session-adapter'
import {
  AgentSessionAcquisitionExitProvenError,
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionAcquisitionRootExitObservedError
} from './structured-agent-session-acquisition-errors'
import {
  AgentSessionAcquisitionRefusal,
  AgentSessionPreSpawnError,
  isAgentSessionPreSpawnError
} from '../providers/structured-agent-session-adapter-errors'
import {
  startupAcquisitionRefusal,
  providerExitObserved,
  startFailureDiagnosticOf,
  structuredAgentSessionStartFailure
} from '../startup/structured-agent-session-failure-text'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import {
  providerExecutableMissing,
  providerLaunchFolderMissing,
  providerSpawnAbsent
} from '../../../provider-process/provider-executable-missing'
import { argumentProblemOf } from '../../agent-launch/structured-agent-arguments-error'
import { agentCliInstallationProblemOf } from '../../agent-launch/agent-cli-installation-error'
import { agentCliInstallationFacts } from '../../../../shared/agent-launch/catalog/agent-cli-installation-problem'

export type FailedAcquisitionWording = {
  record: AgentSessionRecord | null
  newSession: boolean
}

/** Use start-failure wording on the wire; raw host/provider errors stay in logs. */
function failedAcquisitionWireRefusal(
  details: AgentSessionRefusalDetailsByCode['agent_session_operation_invalid'] | undefined,
  wording: FailedAcquisitionWording,
  error: unknown
): AgentSessionWireRefusal {
  const code = 'agent_session_operation_invalid'
  const refusal = details ? refuse(code, details, code) : refuseUnclassified(code, code)
  const { reason } = structuredAgentSessionStartFailure(
    {
      refusal,
      diagnostic: startFailureDiagnosticOf(error),
      argumentProblem: argumentProblemOf(error),
      ...(wording.newSession ? { newSession: true as const } : {})
    },
    structuredAgentSessionFailureWordsContext(wording.record)
  )
  return { ...refusal, message: reason }
}

export function failedAcquisitionSettlement(
  error: unknown,
  wording: FailedAcquisitionWording
): {
  exitProof: AgentSessionAcquisitionExitProof
  outcome: Extract<AgentSessionOperationOutcome, { status: 'failed' }>
} {
  // Cleanup can wrap a pre-spawn refusal in either exit result. A combined cleanup failure
  // does not carry that proof, and the recorded relay still needs its own exit evidence.
  const relayPreSpawn =
    error instanceof KeptProviderRelayPreSpawnRefusalError ||
    ((error instanceof AgentSessionAcquisitionExitProvenError ||
      error instanceof AgentSessionAcquisitionExitUnprovenError) &&
      error.cause instanceof KeptProviderRelayPreSpawnRefusalError)
  if (error instanceof AgentSessionAcquisitionExitUnprovenError && !relayPreSpawn) {
    const outcome = {
      code: 'agent_session_ownership_unknown',
      details: { reason: 'ownerUnproven' as const },
      message: error.message
    }
    return { exitProof: 'unproven', outcome: { status: 'failed', ...outcome } }
  }
  // An unreachable kept agent is unknown, not exited: no death evidence may resettle its last run.
  const exitProof = relayPreSpawn
    ? 'relay-pre-spawn'
    : keptProviderRelayUnreachableWithin(error)
      ? 'unproven'
      : isAgentSessionPreSpawnError(error)
        ? 'processless'
        : error instanceof AgentSessionAcquisitionRootExitObservedError
          ? error.deathEvidenceKind === 'kill-delivered'
            ? 'kill-delivered'
            : 'root-exit-observed'
          : 'exit-proven'
  const raw = error instanceof Error ? error.message : String(error)
  const details = failedAcquisitionDetails(error)
  const message =
    failedAcquisitionRefusal(error, wording)?.refusal.message ??
    // Preserve bare store codes for existing replay/routing behavior.
    (isAgentSessionWireRefusalCode(raw)
      ? raw
      : failedAcquisitionWireRefusal(details, wording, error).message)
  return {
    exitProof,
    outcome: {
      status: 'failed',
      code: 'agent_session_operation_invalid',
      ...(details ? { details } : {}),
      message
    }
  }
}

function isExitProvenAcquisitionFailure(error: unknown): error is Error {
  return (
    error instanceof AgentSessionAcquisitionRootExitObservedError ||
    error instanceof AgentSessionAcquisitionExitProvenError
  )
}

/** No agent outlives the start: its exit was observed, or the spawn never started one. */
function isSpawnSettledAcquisitionFailure(error: unknown): error is Error {
  return isExitProvenAcquisitionFailure(error) || isAgentSessionPreSpawnError(error)
}

/** Only a typed refusal, observed exit or empty spawn names a cause; cleanup absence cannot. */
function failedAcquisitionDetails(
  error: unknown
): AgentSessionRefusalDetailsByCode['agent_session_operation_invalid'] | undefined {
  const installation = agentCliInstallationProblemOf(error)
  if (installation) {
    return { reason: 'attachFailed', ...agentCliInstallationFacts(installation) }
  }
  const argumentProblem = argumentProblemOf(error)
  if (argumentProblem) {
    return { reason: 'attachFailed', argumentProblem }
  }
  const typed = startupAcquisitionRefusal(error)
  if (typed) {
    return { reason: typed.reason, ...(typed.account ? { account: typed.account } : {}) }
  }
  if (isAgentSessionPreSpawnError(error) && error.reason) {
    return { reason: error.reason }
  }
  if (isSpawnSettledAcquisitionFailure(error) && providerExecutableMissing(error)) {
    return { reason: 'cliMissing' }
  }
  if (isSpawnSettledAcquisitionFailure(error) && providerLaunchFolderMissing(error)) {
    return { reason: 'launchFolderMissing' }
  }
  if (isExitProvenAcquisitionFailure(error) && providerExitObserved(error)) {
    return { reason: 'providerStartFailed' }
  }
  return undefined
}

/** Match replay refusal shape; null defers to store-failure classification. */
export function failedAcquisitionRefusal(
  error: unknown,
  wording: FailedAcquisitionWording
): { ok: false; refusal: AgentSessionWireRefusal } | null {
  if (
    error instanceof AgentSessionAcquisitionRefusal ||
    isExitProvenAcquisitionFailure(error) ||
    (isAgentSessionPreSpawnError(error) &&
      (error.reason ||
        argumentProblemOf(error) ||
        agentCliInstallationProblemOf(error) ||
        providerSpawnAbsent(error)))
  ) {
    return {
      ok: false,
      refusal: failedAcquisitionWireRefusal(failedAcquisitionDetails(error), wording, error)
    }
  }
  return null
}

/** Word pre-spawn errors like their replays, retaining raw diagnostics in logs and routing codes unchanged. */
export function preSpawnFailureInWords(error: unknown, wording: FailedAcquisitionWording): unknown {
  if (!isAgentSessionPreSpawnError(error) || /^[a-z0-9_]+$/.test(error.message)) {
    return error
  }
  return new AgentSessionPreSpawnError(error, {
    message: failedAcquisitionSettlement(error, wording).outcome.message
  })
}

/** New-operation retry requires a durably failed operation. */
export function failedCreateRefusal(
  refusal: AgentSessionWireRefusal,
  status: AgentSessionOperationOutcome['status'],
  record: AgentSessionRecord | null
): { ok: false; refusal: AgentSessionWireRefusal } {
  return status === 'failed' && record
    ? {
        ok: false,
        refusal: withAgentSessionRefusalFacts(refusal, {
          ownerVerdict: agentSessionLeaseOwnerVerdict(record.lease)
        })
      }
    : { ok: false, refusal }
}

/** Stamp all refusal shapes from the same durable operation verdict. */
export function stampFailedCreateOwnerVerdict(
  store: {
    getOperationRow: (callerKey: string, operationId: string) => AgentSessionOperationRow | null
    getRecord: (sessionId: string) => AgentSessionRecord | null
  },
  callerKey: string,
  envelope: { sessionId: string; clientOperationId: string },
  result: AgentSessionMutationResult<AgentSessionAttachResult>
): AgentSessionMutationResult<AgentSessionAttachResult> {
  if (result.ok) {
    return result
  }
  const row = store.getOperationRow(callerKey, envelope.clientOperationId)
  return failedCreateRefusal(
    result.refusal,
    row?.outcome.status ?? 'pending',
    store.getRecord(envelope.sessionId)
  )
}
