import { randomUUID } from 'node:crypto'
import type { AgentSessionModelCatalogObservation } from '../../shared/agent-session/agent-session-model-catalog-wire'
import { AGENT_SESSION_MODEL_CATALOG_OBSERVATION_CAPABILITY } from '../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { getOptionalStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

/** Set only by --refresh: the host must echo this ID on a listing it finished after the request began. */
export type RefreshRequest = { requestId: string }

// The caller may name the request so it can match the proof to it; otherwise the CLI names it.
export function refreshRequest(flags: Map<string, string | boolean>): RefreshRequest | undefined {
  const requestId = getOptionalStringFlag(flags, 'request-id')
  if (!flags.has('refresh')) {
    if (flags.has('request-id')) {
      throw new RuntimeClientError('invalid_argument', '--request-id needs --refresh.')
    }
    return undefined
  }
  if (flags.has('request-id') && (requestId === undefined || requestId.length > 128)) {
    throw new RuntimeClientError('invalid_argument', '--request-id must be 1-128 characters.')
  }
  return { requestId: requestId ?? randomUUID() }
}

export function rejectRefreshWithoutAgent(flags: Map<string, string | boolean>): void {
  if (flags.has('refresh')) {
    throw new RuntimeClientError('capability_unsupported', '--refresh needs --agent <id>.')
  }
  // The all-agents listing never refreshes, so a request ID there is refused like anywhere else.
  refreshRequest(flags)
}

export function refreshParams(refresh: RefreshRequest | undefined) {
  return refresh ? { relist: true as const, requestId: refresh.requestId } : {}
}

/** A refresh needs a host that reports observations; plain listing does not. */
export function refreshUnsupportedMessage(
  capabilities: readonly string[] | undefined,
  refresh: RefreshRequest | undefined
): string | undefined {
  return refresh && !capabilities?.includes(AGENT_SESSION_MODEL_CATALOG_OBSERVATION_CAPABILITY)
    ? 'Update Orca on the connected host to refresh provider model IDs.'
    : undefined
}

// A refresh counts only when the host reports a listing completed after this request began.
export function assertRefreshProven(
  agent: string,
  observation: AgentSessionModelCatalogObservation | undefined,
  refresh: RefreshRequest | undefined
): void {
  // The wire allows only the literal true; anything else is not a proof.
  if (refresh && (observation?.requestId !== refresh.requestId || observation.refreshed !== true)) {
    throw new RuntimeClientError(
      'model_catalog_refresh_unproven',
      `${agent}: Orca did not confirm a fresh model listing. Try again.`,
      { agent, observation: observation ?? null }
    )
  }
}
