import type { SleepingAgentLaunchConfig } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  pickHostTurnEnd,
  type AgentStatusOrchestrationContext
} from '../../../shared/agent-status/contracts/agent-status-types'
import { publishedOrcaSessionId } from '../identity/pane-agent-identities'
import { cliWriterTopology } from '../server/cli-writer-topology'
import type { EnrichedAgentHookEventPayload } from '../server/server-types'

export type PaneRendererMeta = {
  launchConfig?: SleepingAgentLaunchConfig | null
  orchestration?: AgentStatusOrchestrationContext
  terminalHandle?: string
}

/**
 * Projects an enriched hook row into the exact renderer IPC payload, shared between the utility
 * host (direct MessagePort delivery) and main-process fallback (`webContents.send`).
 * Returns null for rows that should not be forwarded to renderer windows.
 */
export function buildRendererAgentStatusEvent(
  row: EnrichedAgentHookEventPayload,
  meta?: PaneRendererMeta
): AgentStatusIpcPayload | null {
  if (row.structuredHost) {
    return null
  }
  const {
    paneKey,
    tabId,
    worktreeId,
    connectionId,
    payload,
    receivedAt,
    evidenceObservedAt,
    stateStartedAt,
    turnStartedAt,
    turnEndedAt,
    turnEndDisposition,
    launchToken,
    providerSession,
    providerSessionOnly,
    promptInteractionKey,
    restoredUnconfirmed,
    observation,
    isReplay,
    authorityRestartId,
    programStatus,
    programStatusOnly,
    paneSleep,
    agentIdentity,
    agentPresence
  } = row
  const launchConfig = meta?.launchConfig
  const shared = cliWriterTopology(row) === 'shared' ? { executionHost: 'shared' as const } : {}
  if (providerSessionOnly) {
    if (agentPresence?.ended) {
      return null
    }
    return {
      ...payload,
      paneKey,
      ...(launchToken ? { launchToken } : {}),
      ...(launchConfig !== undefined ? { launchConfig } : {}),
      tabId,
      worktreeId,
      connectionId,
      receivedAt,
      ...(evidenceObservedAt !== undefined ? { evidenceObservedAt } : {}),
      stateStartedAt,
      ...(providerSession ? { providerSession } : {}),
      ...(observation ? { observation } : {}),
      ...shared,
      providerSessionOnly: true
    }
  }
  const terminalHandle = meta?.terminalHandle ?? row.terminalHandle
  const orchestration = meta?.orchestration
  return {
    ...(authorityRestartId && isReplay !== true ? { authorityRestartId } : {}),
    ...payload,
    paneKey,
    ...(launchToken ? { launchToken } : {}),
    ...(launchConfig !== undefined ? { launchConfig } : {}),
    ...(terminalHandle ? { terminalHandle } : {}),
    tabId,
    worktreeId,
    connectionId,
    receivedAt,
    ...(evidenceObservedAt !== undefined ? { evidenceObservedAt } : {}),
    stateStartedAt,
    ...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
    ...pickHostTurnEnd({ turnEndedAt, turnEndDisposition }),
    ...(providerSession ? { providerSession } : {}),
    ...(publishedOrcaSessionId(agentIdentity) !== undefined
      ? { orcaSessionId: publishedOrcaSessionId(agentIdentity) }
      : {}),
    ...(promptInteractionKey ? { promptInteractionKey } : {}),
    ...(restoredUnconfirmed ? { restoredUnconfirmed: true } : {}),
    ...(observation ? { observation } : {}),
    ...(orchestration ? { orchestration } : {}),
    ...(programStatus ? { programStatus } : {}),
    ...(programStatusOnly === true ? { programStatusOnly: true } : {}),
    ...(paneSleep ? { paneSleep } : {}),
    ...shared,
    ...(agentPresence?.session && !agentPresence.ended
      ? { paneOwner: { agent: agentPresence.agent, session: agentPresence.session } }
      : {}),
    ...(isReplay === true ? { isReplay: true } : {})
  }
}
