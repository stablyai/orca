import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { pickHostTurnEnd } from '#shared/agent-status/contracts/agent-status-types'
import { publishedOrcaSessionId } from '../../identity/pane-agent-identities'
import { cliWriterTopology } from './cli-writer-topology'
import type { EnrichedAgentHookEventPayload } from './status-row-types'

export function toAgentStatusIpcPayload(
  entry: EnrichedAgentHookEventPayload
): AgentStatusIpcPayload {
  return {
    paneKey: entry.paneKey,
    ...(entry.paneSleep ? { paneSleep: entry.paneSleep } : {}),
    ...(entry.launchToken ? { launchToken: entry.launchToken } : {}),
    tabId: entry.tabId,
    worktreeId: entry.worktreeId,
    connectionId: entry.connectionId,
    receivedAt: entry.receivedAt,
    ...(entry.evidenceObservedAt !== undefined
      ? { evidenceObservedAt: entry.evidenceObservedAt }
      : {}),
    stateStartedAt: entry.stateStartedAt,
    ...(entry.turnStartedAt !== undefined ? { turnStartedAt: entry.turnStartedAt } : {}),
    ...(entry.personSentAt !== undefined ? { personSentAt: entry.personSentAt } : {}),
    ...pickHostTurnEnd(entry),
    ...(entry.providerSession ? { providerSession: entry.providerSession } : {}),
    ...(cliWriterTopology(entry) === 'shared' ? { executionHost: 'shared' as const } : {}),
    ...(entry.providerSessionOnly ? { providerSessionOnly: true } : {}),
    ...(entry.providerSessionOnly && entry.agentPresence?.ended
      ? { agentEnded: true as const }
      : {}),
    ...(entry.promptInteractionKey ? { promptInteractionKey: entry.promptInteractionKey } : {}),
    ...(entry.restoredUnconfirmed ? { restoredUnconfirmed: true } : {}),
    ...(entry.observation ? { observation: entry.observation } : {}),
    ...(entry.structuredHost ? { structuredHost: entry.structuredHost } : {}),
    ...(entry.terminalHandle ? { terminalHandle: entry.terminalHandle } : {}),
    ...(entry.programStatus ? { programStatus: entry.programStatus } : {}),
    ...(entry.waitReason ? { waitReason: entry.waitReason } : {}),
    ...(publishedOrcaSessionId(entry.agentIdentity) !== undefined
      ? { orcaSessionId: publishedOrcaSessionId(entry.agentIdentity) }
      : {}),
    ...entry.payload
  }
}
