// Which kind of agent_error a turn ended with, from typed fields only, never the agent's words.
import type { AgentJournalStatusItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import type { ConnectorFailure } from '../../shared/connectors/connector-cloud-contract'
import { readCodexErrorInfo } from '../codex/app-server/codex-structured-thread-facts'
import { isProviderRecord } from '../provider-process/provider-json-record'

export type AgentErrorFrame = AgentJournalStatusItem['providerFrame']

const CODEX_CONNECTION_ERRORS = new Set([
  'httpConnectionFailed',
  'responseStreamConnectionFailed',
  'responseStreamDisconnected'
])

function framePayload(frame: AgentErrorFrame): Record<string, unknown> | undefined {
  if (!frame || frame.payload?.truncated) {
    return undefined
  }
  try {
    const payload: unknown = JSON.parse(frame.payload?.head ?? '')
    return isProviderRecord(payload) ? payload : undefined
  } catch {
    return undefined
  }
}

type FrameError = { status?: number; internal?: boolean; connectionLost?: boolean }

function frameError(frame: AgentErrorFrame): FrameError {
  const payload = framePayload(frame)
  if (!payload) {
    return {}
  }
  if (frame?.provider === 'claude') {
    return {
      ...httpError(payload.api_error_status),
      connectionLost: payload.api_error === 'connection_failed'
    }
  }
  if (frame?.provider !== 'codex') {
    return {}
  }
  const info = readCodexErrorInfo(isProviderRecord(payload.turn) ? payload.turn : payload)
  return info
    ? {
        ...httpError(info.status),
        internal: info.error === 'internalServerError',
        connectionLost: CODEX_CONNECTION_ERRORS.has(info.error)
      }
    : {}
}

const httpError = (status: unknown): { status?: number } =>
  typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
    ? { status }
    : {}

/** `cause`, and the HTTP error beside the two causes whose line names it. */
export function agentErrorCause(
  fact: AgentSessionFailureFact | undefined,
  frame?: AgentErrorFrame
): Pick<ConnectorFailure, 'cause' | 'httpStatus'> {
  if (fact?.kind === 'modelUnavailable') {
    return { cause: 'model_unavailable' }
  }
  const { status, internal, connectionLost } = frameError(frame)
  const httpStatus = status === undefined ? {} : { httpStatus: status }
  if (fact?.kind === 'providerUnavailable') {
    return { cause: 'overloaded', ...httpStatus }
  }
  // Any other typed failure is its own cause, whatever an error row beside it says.
  if (fact && fact.kind !== 'providerResponseFailed') {
    return { cause: 'other' }
  }
  if (status === 429 || status === 529) {
    return { cause: 'overloaded', ...httpStatus }
  }
  if (status !== undefined && status >= 500) {
    return { cause: 'unavailable', ...httpStatus }
  }
  if (internal) {
    return { cause: 'unavailable' }
  }
  return { cause: status === undefined && connectionLost ? 'connection_lost' : 'other' }
}
