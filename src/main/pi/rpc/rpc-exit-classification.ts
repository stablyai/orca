import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  providerDiagnosticOf,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import {
  AgentSessionAcquisitionExitProvenError,
  AgentSessionAcquisitionRootExitObservedError
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import { providerStartupFailureFact } from '../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import {
  providerSpawnAbsent,
  withProviderSpawnAbsence
} from '../../provider-process/provider-executable-missing'
import { JsonlRpcResponseError } from '../../jsonl-rpc/peer-reply'
import type { AgentSessionCloseObserver } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import type { PiRpcConnection, PiRpcSession } from './rpc-session'
import {
  providerOutcomeLost,
  withLostProviderOutcome
} from '../../provider-process/provider-process-exit-status'

export function mayBeWindowsSessionEnd(exit?: ProviderProcessExit): boolean {
  return (
    process.platform === 'win32' &&
    exit?.code === 0x40010004 &&
    exit.signal === null &&
    !exit.processless &&
    !exit.outcomeLost &&
    !exit.ownerLost &&
    !exit.relayStop
  )
}

export async function closePiRpcSession(
  session: PiRpcSession | undefined,
  requested: boolean,
  observeClose?: AgentSessionCloseObserver
): Promise<boolean> {
  if (!session) {
    return true
  }
  // A start closed before it opened never needs its bot tools handoff again.
  await session.resolvedLaunch.release?.().catch(() => {})
  const result = await session.close(requested)
  if (session.connection.outcomeLost) {
    observeClose?.({ outcomeLost: true })
  }
  if (result.root !== 'exited' && !result.killDelivered) {
    return false
  }
  if (result.root !== 'exited' || result.tree !== 'exited') {
    throw new AgentSessionAcquisitionRootExitObservedError(
      new Error('Pi writer stopped without descendant exit proof'),
      result.root === 'exited' ? 'exit-observed' : 'kill-delivered'
    )
  }
  return true
}

export function piExitOutcomeLost(
  connection: Pick<PiRpcConnection, 'outcomeLost'>,
  error: Error,
  cause: Error
): boolean {
  return Boolean(connection.outcomeLost || providerOutcomeLost(error) || providerOutcomeLost(cause))
}

/** How an unexpected Pi exit reads; a Pi that never ran names its missing CLI or folder. */
export function piExitFailure(error: Error, cause: Error): SubmissionRejectionFact {
  if (providerOutcomeLost(error) || providerOutcomeLost(cause)) {
    return agentSessionFailureFact('hostFault')
  }
  if (providerSpawnAbsent(error)) {
    return providerStartupFailureFact(error)
  }
  return agentSessionFailureFact('providerExited', {
    detail:
      providerDiagnosticOf(cause) ??
      providerDiagnosticOf(error) ??
      (cause instanceof JsonlRpcResponseError
        ? providerDiagnostic(cause.message, 'person')
        : undefined)
  })
}

/** What a failed Pi start throws once its close settled; null while the root's exit is unproven. */
export function piStartExitError(
  error: unknown,
  connection: Pick<PiRpcConnection, 'processless' | 'spawnAbsence' | 'outcomeLost'>,
  result: Awaited<ReturnType<PiRpcConnection['close']>> | null
): Error | null {
  if (result?.killDelivered && result.root !== 'exited') {
    return new AgentSessionAcquisitionRootExitObservedError(error, 'kill-delivered')
  }
  if (result?.root !== 'exited') {
    return null
  }
  // The start's own error may predate the exit report that proved the CLI or folder missing.
  const cause = withProviderSpawnAbsence(
    error instanceof Error ? error : new Error(String(error)),
    connection.spawnAbsence
  )
  withLostProviderOutcome(cause, connection)
  return connection.processless
    ? new AgentSessionAcquisitionExitProvenError(cause)
    : new AgentSessionAcquisitionRootExitObservedError(cause)
}
