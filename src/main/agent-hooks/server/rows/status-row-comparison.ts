import { structuralValuesEqualIgnoringUndefined } from '#shared/collections/structural-value-equality'
import { publishedOrcaSessionId } from '../../identity/pane-agent-identities'
import { cliWriterTopology } from './cli-writer-topology'
import type { EnrichedAgentHookEventPayload } from './status-row-types'
import type { AgentHookStatusRowIdentity } from './status-subscribers'

export function toMutationIdentity(
  row: EnrichedAgentHookEventPayload | null | undefined
): AgentHookStatusRowIdentity | null {
  if (!row) {
    return null
  }
  return {
    paneKey: row.paneKey,
    ...(row.providerSession ? { providerSession: row.providerSession } : {}),
    ...(row.payload.agentType ? { agentType: row.payload.agentType } : {}),
    ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}),
    ...(row.terminalHandle ? { terminalHandle: row.terminalHandle } : {})
  }
}

// Field-wise comparison matching toAgentStatusIpcPayload minus transient clocks/tokens
// (receivedAt, evidenceObservedAt, observation, promptInteractionKey) without allocating.
export function semanticRowsEqual(
  before: EnrichedAgentHookEventPayload | null | undefined,
  after: EnrichedAgentHookEventPayload | null | undefined
): boolean {
  if (before === after || (!before && !after)) {
    return true
  }
  if (!before || !after) {
    return false
  }
  // An identical stop from the resumed launch must reach recovery after a foreign stop.
  if (
    after.payload.agentType === 'claude' &&
    (after.hookEventName === 'Stop' || after.hookEventName === 'StopFailure') &&
    after.launchToken &&
    after.launchToken !== before.launchToken
  ) {
    return false
  }
  return (
    Object.is(before.payload.state, after.payload.state) &&
    Object.is(before.paneKey, after.paneKey) &&
    Object.is(before.tabId, after.tabId) &&
    Object.is(before.worktreeId, after.worktreeId) &&
    Object.is(before.connectionId, after.connectionId) &&
    Object.is(before.stateStartedAt, after.stateStartedAt) &&
    Object.is(before.turnStartedAt, after.turnStartedAt) &&
    Object.is(before.turnEndedAt, after.turnEndedAt) &&
    Object.is(before.turnEndDisposition, after.turnEndDisposition) &&
    (cliWriterTopology(before) === 'shared') === (cliWriterTopology(after) === 'shared') &&
    Boolean(before.providerSessionOnly) === Boolean(after.providerSessionOnly) &&
    Boolean(before.providerSessionOnly && before.agentPresence?.ended) ===
      Boolean(after.providerSessionOnly && after.agentPresence?.ended) &&
    Boolean(before.restoredUnconfirmed) === Boolean(after.restoredUnconfirmed) &&
    (before.structuredHost || undefined) === (after.structuredHost || undefined) &&
    (before.terminalHandle || undefined) === (after.terminalHandle || undefined) &&
    Object.is(
      publishedOrcaSessionId(before.agentIdentity),
      publishedOrcaSessionId(after.agentIdentity)
    ) &&
    structuralValuesEqualIgnoringUndefined(before.paneSleep, after.paneSleep) &&
    structuralValuesEqualIgnoringUndefined(before.providerSession, after.providerSession) &&
    structuralValuesEqualIgnoringUndefined(before.programStatus, after.programStatus) &&
    structuralValuesEqualIgnoringUndefined(before.payload, after.payload)
  )
}
