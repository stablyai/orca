import {
  isAgentSessionExecutionClaim,
  type AgentSessionExecutionClaim
} from '../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'

export type CodexSessionHandoverIdentity = {
  codexHome: string
  providerSessionId: string
  transcriptPath: string
}

export type CodexSessionHandoverRequest = {
  sessionId: string
  expectedIncarnationId: string
  expectedClaimGeneration: string
  operationId: string
  claim: AgentSessionExecutionClaim
  identity: CodexSessionHandoverIdentity
}

export type CodexSessionHandoverResult =
  | { kind: 'released' }
  | { kind: 'blocked'; reason: 'busy' | 'attached' | 'unknown' | 'release_timeout' }

const bounded = (value: unknown, limit: number): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= limit &&
  Array.from(value).every((char) => char.charCodeAt(0) >= 32)

export function isCodexSessionHandoverIdentity(
  value: unknown
): value is CodexSessionHandoverIdentity {
  return (
    typeof value === 'object' &&
    value !== null &&
    'codexHome' in value &&
    bounded(value.codexHome, 4096) &&
    'transcriptPath' in value &&
    bounded(value.transcriptPath, 4096) &&
    'providerSessionId' in value &&
    typeof value.providerSessionId === 'string' &&
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i.test(
      value.providerSessionId
    )
  )
}

export function isCodexSessionHandoverRequest(
  value: unknown
): value is CodexSessionHandoverRequest {
  return (
    typeof value === 'object' &&
    value !== null &&
    'sessionId' in value &&
    bounded(value.sessionId, 4096) &&
    'expectedIncarnationId' in value &&
    bounded(value.expectedIncarnationId, 128) &&
    'expectedClaimGeneration' in value &&
    bounded(value.expectedClaimGeneration, 128) &&
    'operationId' in value &&
    bounded(value.operationId, 128) &&
    'claim' in value &&
    isAgentSessionExecutionClaim(value.claim) &&
    value.claim.agent === 'codex' &&
    'identity' in value &&
    isCodexSessionHandoverIdentity(value.identity)
  )
}

export function isCodexSessionHandoverResult(value: unknown): value is CodexSessionHandoverResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    (value.kind === 'released' ||
      (value.kind === 'blocked' &&
        'reason' in value &&
        (value.reason === 'busy' ||
          value.reason === 'attached' ||
          value.reason === 'unknown' ||
          value.reason === 'release_timeout')))
  )
}
