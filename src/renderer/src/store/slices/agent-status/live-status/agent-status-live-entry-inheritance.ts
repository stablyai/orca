import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { sameAgentStatusSessionOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import { workingPromptId } from '#shared/notifications/thread-snooze'
import { canonicalOrchestrationForRow } from '@/runtime/agent-orchestration/visible-agent-orchestration'
import type {
  AgentStatusMetadata,
  AgentStatusPayload,
  AgentStatusRouting
} from '../contracts/agent-status-contract'
import { mergeCurrentOrchestrationContext } from '../orchestration/agent-status-orchestration-context'
import type { AgentStatusLiveEntryArgs } from './agent-status-live-entry-contract'

// Each rule answers one question: what a pane's row keeps when an update does not say.

type AgentType = AgentStatusEntry['agentType']

/** Which mirrored host row this client write replaces, kept until the host's next row is adopted. */
export function replacedHostRow(
  existing: AgentStatusEntry | undefined
): Pick<AgentStatusEntry, 'replacedHostUpdatedAt'> {
  const replacedHostUpdatedAt =
    existing?.mirroredEvidenceReceivedAt !== undefined
      ? existing.updatedAt
      : existing?.replacedHostUpdatedAt
  return replacedHostUpdatedAt !== undefined ? { replacedHostUpdatedAt } : {}
}

export function inheritedWorkingPrompt(
  existing: AgentStatusEntry | undefined,
  entry: AgentStatusEntry
): string | undefined {
  if (
    entry.state !== 'working' ||
    entry.prompt ||
    entry.commandOnly ||
    existing?.state !== 'working' ||
    existing.commandOnly ||
    existing.restoredUnconfirmed ||
    existing.agentType !== entry.agentType ||
    existing.turnStartedAt !== entry.turnStartedAt ||
    existing.stateStartedAt !== entry.stateStartedAt ||
    !sameAgentStatusSessionOwner(existing, entry)
  ) {
    return undefined
  }
  return workingPromptId(existing)
}

export function resolveLiveEntryOrchestration(
  { state, paneKey, payload }: Pick<AgentStatusLiveEntryArgs, 'state' | 'paneKey' | 'payload'>,
  existing: AgentStatusEntry | undefined
): AgentStatusEntry['orchestration'] {
  const current = canonicalOrchestrationForRow(state, paneKey)
  const merged = current && mergeCurrentOrchestrationContext(existing?.orchestration, current)
  if (payload.orchestration) {
    return mergeCurrentOrchestrationContext(
      merged ?? existing?.orchestration,
      payload.orchestration
    )
  }
  return merged ?? (payload.state === 'done' ? existing?.orchestration : undefined)
}

/** Only the host names conversations. Its row naming the conversation is authoritative, a missing
 *  stamp included (a settled miss clears a pending null); an ID-less local update keeps the
 *  id only for the very same agent, owner and provider key (locator included). */
export function resolveLiveEntryOrcaSessionId(
  existing: AgentStatusEntry | undefined,
  agentType: AgentType,
  providerSession: AgentProviderSessionMetadata | undefined,
  routing: AgentStatusRouting | undefined,
  metadata: AgentStatusMetadata | undefined
): AgentStatusEntry['orcaSessionId'] {
  if (metadata?.providerSession || metadata?.orcaSessionId !== undefined) {
    return metadata.orcaSessionId
  }
  const sameConversation =
    existing?.agentType === agentType &&
    (routing?.connectionId === undefined ||
      routing.connectionId === (existing?.connectionId ?? null)) &&
    agentProviderSessionsEqual(agentType, existing?.providerSession, providerSession)
  return sameConversation ? existing?.orcaSessionId : undefined
}

function shouldClearLiveEntryModel(
  existing: AgentStatusEntry | undefined,
  agentType: AgentType,
  payload: AgentStatusPayload,
  metadata: AgentStatusMetadata | undefined
): boolean {
  const hasBothProviderSessions = Boolean(existing?.providerSession && metadata?.providerSession)
  const sameConfirmedProviderSession =
    hasBothProviderSessions &&
    agentProviderSessionsEqual(agentType, existing?.providerSession, metadata?.providerSession)
  if (hasBothProviderSessions && !sameConfirmedProviderSession) {
    return true
  }
  if (metadata?.terminalResumeEligible === false) {
    return true
  }
  return (
    payload.sessionBoundary === true &&
    payload.hasEarlierTurns !== true &&
    (payload.observation === undefined || payload.observation.origin === 'hook') &&
    !sameConfirmedProviderSession
  )
}

/** The switch command belongs to the model it came with; keep it while that model is kept (#26191). */
export function resolveLiveEntryModel(
  existing: AgentStatusEntry | undefined,
  agentType: AgentType,
  payload: AgentStatusPayload,
  metadata?: AgentStatusMetadata
): Pick<AgentStatusEntry, 'model' | 'modelSwitchCommand' | 'promptCacheTtlMs'> {
  const clearModel = shouldClearLiveEntryModel(existing, agentType, payload, metadata)
  const kept =
    !clearModel && payload.model === undefined && existing?.agentType === agentType
      ? existing
      : undefined
  const modelSwitchCommand = payload.modelSwitchCommand ?? kept?.modelSwitchCommand
  const promptCacheTtlMs = payload.promptCacheTtlMs ?? kept?.promptCacheTtlMs
  return {
    model: payload.model ?? kept?.model,
    ...(modelSwitchCommand ? { modelSwitchCommand } : {}),
    ...(promptCacheTtlMs ? { promptCacheTtlMs } : {})
  }
}

export function resolveLiveEntryConnection(
  { state, paneKey, routing }: Pick<AgentStatusLiveEntryArgs, 'state' | 'paneKey' | 'routing'>,
  existing: AgentStatusEntry | undefined
): Pick<AgentStatusEntry, 'connectionId'> {
  const source = [routing, existing, state.sleepingAgentSessionsByPaneKey[paneKey]].find(
    (candidate) => candidate?.connectionId !== undefined
  )
  return source ? { connectionId: source.connectionId } : {}
}

/** A repeated Done that adds no message or prompt still describes the boundary it repeats. */
export function resolveLiveEntryBoundary(
  existing: AgentStatusEntry | undefined,
  payload: AgentStatusPayload
): Pick<AgentStatusEntry, 'sessionBoundary' | 'hasEarlierTurns'> {
  const repeatsDone =
    existing?.state === 'done' &&
    payload.state === 'done' &&
    payload.lastAssistantMessage === undefined &&
    payload.prompt === existing.prompt
  const source =
    payload.sessionBoundary !== undefined ? payload : repeatsDone ? existing : undefined
  return {
    sessionBoundary: source?.sessionBoundary,
    hasEarlierTurns: source?.hasEarlierTurns
  }
}
