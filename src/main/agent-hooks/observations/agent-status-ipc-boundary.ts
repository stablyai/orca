import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  mintFleetAgentStatusEvidence,
  type FleetAgentStatusEvidence,
  type FleetEvidenceBinding
} from '../../../shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import { isValidTerminalTabId } from '../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type { TerminalRecordsPart } from '../../runtime/terminal/records/terminal-records-part'
import type { PaneAgentsPart } from '../../runtime/agent-session/status/pane-agents-part'
import type { TerminalLaunches } from '../../runtime/terminal/launch/terminal-launches-contract'

export type AgentStatusRuntimeEnrichment = {
  parts: {
    records: Pick<TerminalRecordsPart, 'getTerminalProcessIncarnation'>
    agents: Pick<
      PaneAgentsPart,
      'getAgentStatusTerminalHandleForPaneKey' | 'getAgentStatusOrchestrationContextForPaneKey'
    >
  }
}

export type AgentStatusIpcRuntime = AgentStatusRuntimeEnrichment & {
  parts: { launches: Pick<TerminalLaunches, 'getLaunchStatementForPaneKey'> }
}

const MAX_AGENT_STATUS_DROP_TAB_ID_LENGTH = 160

/** Identity at ingestion, captured by AgentStatusObservedPaneIdentities. */
export type ObservedAgentStatusPaneIdentity =
  | {
      kind: 'observed'
      terminalHandle: string
      processIncarnation: string
      statusRow?: Pick<AgentStatusIpcPayload, 'connectionId' | 'receivedAt' | 'observation'>
      /** The orchestration dispatch that owned the pane then, not whichever owns it now. */
      dispatchId: string | null
    }
  /** Hydrated replay rows stay restoredUnconfirmed and cannot project live. */
  | { kind: 'unobserved' }

/** Resolve terminal identity once for renderer IPC and orchestration fleet evidence. */
export function resolveAgentStatusBinding(
  paneKey: string,
  runtime: AgentStatusRuntimeEnrichment | undefined
): FleetEvidenceBinding {
  const terminalHandle = runtime?.parts.agents.getAgentStatusTerminalHandleForPaneKey(paneKey)
  if (!terminalHandle) {
    return { kind: 'unresolved', reason: 'pane_not_bound' }
  }
  const processIncarnation = runtime?.parts.records.getTerminalProcessIncarnation(terminalHandle)
  if (!processIncarnation) {
    return { kind: 'unresolved', reason: 'incarnation_unbound' }
  }
  const dispatchId =
    runtime?.parts.agents.getAgentStatusOrchestrationContextForPaneKey(paneKey)?.dispatchId
  return dispatchId
    ? { kind: 'worker', dispatchId, terminalHandle, paneKey, processIncarnation }
    : { kind: 'pane', terminalHandle, paneKey, processIncarnation }
}

/** Fence ingestion identity against the current process; replay rows remain unconfirmed without inventing observations. */
export function resolveObservedAgentStatusBinding(
  paneKey: string,
  runtime: AgentStatusRuntimeEnrichment | undefined,
  observed: ObservedAgentStatusPaneIdentity
): FleetEvidenceBinding {
  const current = resolveAgentStatusBinding(paneKey, runtime)
  if (observed.kind === 'unobserved' || current.kind === 'unresolved') {
    return current
  }
  if (
    current.terminalHandle !== observed.terminalHandle ||
    current.processIncarnation !== observed.processIncarnation
  ) {
    return { kind: 'unresolved', reason: 'stale_incarnation' }
  }
  const terminal = {
    terminalHandle: observed.terminalHandle,
    paneKey,
    processIncarnation: observed.processIncarnation
  }
  return observed.dispatchId
    ? { kind: 'worker', dispatchId: observed.dispatchId, ...terminal }
    : { kind: 'pane', ...terminal }
}

export function mintAgentStatusFleetEvidence(
  data: AgentStatusIpcPayload,
  runtime: AgentStatusRuntimeEnrichment | undefined,
  observed: ObservedAgentStatusPaneIdentity
): FleetAgentStatusEvidence {
  return mintFleetAgentStatusEvidence(
    data,
    resolveObservedAgentStatusBinding(data.paneKey, runtime, observed)
  )
}

/** Share identity lookup while preserving optional wire fields understood by older renderers. */
export function enrichAgentStatusIpcPayload(
  data: AgentStatusIpcPayload,
  runtime: AgentStatusIpcRuntime | undefined
): AgentStatusIpcPayload {
  if (!runtime) {
    return data
  }
  const terminalHandle = runtime.parts.agents.getAgentStatusTerminalHandleForPaneKey(data.paneKey)
  const orchestration = runtime.parts.agents.getAgentStatusOrchestrationContextForPaneKey(
    data.paneKey
  )
  const launchConfig = runtime.parts.launches.getLaunchStatementForPaneKey(data.paneKey, data, true)
  return {
    ...data,
    ...(terminalHandle ? { terminalHandle } : {}),
    ...(launchConfig !== undefined ? { launchConfig } : {}),
    ...(orchestration ? { orchestration } : {})
  }
}

export function isValidAgentStatusDropTabId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_AGENT_STATUS_DROP_TAB_ID_LENGTH &&
    value.trim() === value &&
    isValidTerminalTabId(value)
  )
}
