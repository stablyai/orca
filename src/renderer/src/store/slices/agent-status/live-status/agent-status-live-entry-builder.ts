import { agentProviderSessionsEqual } from '../../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { sameAgentStatusTerminalOwner } from '../../../../../../shared/agent-status/identity/agent-status-terminal-owner'
import { resolveAgentStatusLiveEntryTiming } from './agent-status-live-entry-timing'
import { resolveAgentStatusLiveEntryMainAgent } from './agent-status-live-entry-main-agent'
import { resolveAgentStatusLiveEntryStateHistory } from '../../../../../../shared/agent-status/lifecycle/agent-status-live-entry-state-history'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  resolveAgentStatusIdentity,
  shouldSuppressInheritedTerminalStatus
} from '../../../../../../shared/agent-status/identity/agent-status-identity'
import { isCommandCodeNewTurnWhileWorking } from '../../../../../../shared/agent-status/output/command-code-turn-boundary'
import {
  invocationLaunchConfig,
  ownerLaunchAttested,
  registryEntryMatchesStatus
} from '../launch-config/agent-status-launch-config'
import {
  findAgentPaneWorktreeId,
  getTabIdFromPaneKey
} from '../pane-authority/agent-status-pane-key-tab-binding'
import { deriveAgentStatusLiveFacts } from './agent-status-live-facts'
import {
  localAgentConversationAcceptance,
  conversationSessionStartedAt
} from '../conversation/agent-conversation-acceptance'
import { liveEntryChildFields } from './agent-status-live-entry-children'
import {
  inheritedWorkingPrompt,
  replacedHostRow,
  resolveLiveEntryBoundary,
  resolveLiveEntryConnection,
  resolveLiveEntryModel,
  resolveLiveEntryOrcaSessionId,
  resolveLiveEntryOrchestration
} from './agent-status-live-entry-inheritance'
import {
  canReuseStatusProviderSession,
  statusRetainsResumableIdentity
} from '../../../../../../shared/agent-session/lifecycle/resume/agent-resume-record-from-status'

import type {
  AgentStatusLiveEntryArgs,
  AgentStatusLiveEntryBuild,
  AgentStatusLiveEntryRejection
} from './agent-status-live-entry-contract'

/** Build one accepted live row and the derived map-update facts, or say why the frame was rejected. */
export function buildAgentStatusLiveEntry(
  args: AgentStatusLiveEntryArgs
): AgentStatusLiveEntryBuild | AgentStatusLiveEntryRejection {
  const { state, paneKey, payload, terminalTitle, timing, routing, metadata, updatedAt } = args
  const existing = state.agentStatusByPaneKey.get(paneKey)
  if (existing && updatedAt < existing.updatedAt && !timing?.allowOlderTimestamp) {
    return { entry: null, reason: 'stale' }
  }
  const effectiveTitle = terminalTitle ?? existing?.terminalTitle
  const { history, lastCompletedAssistantMessage, stateObservedAt } =
    resolveAgentStatusLiveEntryStateHistory(existing, payload, updatedAt)
  const identity = resolveLiveEntryIdentity(args, existing)
  const commandCodeNewTurn =
    existing !== undefined &&
    isCommandCodeNewTurnWhileWorking({
      agentType: identity.agentType,
      previousState: existing.state,
      incomingState: payload.state,
      previousPrompt: existing.prompt,
      incomingPrompt: payload.prompt,
      previousPromptInteractionKey: existing.promptInteractionKey,
      incomingPromptInteractionKey: payload.promptInteractionKey
    })
  const promptInteractionKey =
    payload.promptInteractionKey ??
    (payload.prompt === existing?.prompt ? existing?.promptInteractionKey : undefined)
  const { stateStartedAt, turnStartedAt, turnEnd } = resolveAgentStatusLiveEntryTiming(
    existing,
    identity.agentType,
    { payload, timing, routing, metadata, updatedAt },
    commandCodeNewTurn
  )
  if (
    existing &&
    shouldSuppressInheritedTerminalStatus({
      inheritedFromActivePane: identity.inheritedFromActivePane
    })
  ) {
    return { entry: null, reason: 'suppressed-inherited-terminal' }
  }
  const orchestration = resolveLiveEntryOrchestration(args, existing)
  const conversation = localAgentConversationAcceptance(args, identity.agentType)
  const predecessorEligible = canReuseStatusProviderSession(existing, {
    agentType: identity.agentType,
    state: payload.state
  })
  const existingProviderSession = predecessorEligible ? existing.providerSession : undefined
  const providerSession =
    metadata?.providerSession ?? (!conversation.reset ? existingProviderSession : undefined)
  const providerSessionChanged =
    Boolean(metadata?.providerSession && existingProviderSession) &&
    !agentProviderSessionsEqual(
      identity.agentType,
      metadata?.providerSession,
      existingProviderSession
    )
  const hasBothProviderSessions = Boolean(existing?.providerSession && metadata?.providerSession)
  const sameConfirmedProviderSession =
    hasBothProviderSessions &&
    agentProviderSessionsEqual(
      identity.agentType,
      existing?.providerSession,
      metadata?.providerSession
    )
  const rawProviderSessionChanged = hasBothProviderSessions && !sameConfirmedProviderSession
  const clearModel =
    rawProviderSessionChanged ||
    (payload.sessionBoundary === true &&
      payload.hasEarlierTurns !== true &&
      (payload.observation === undefined || payload.observation.origin === 'hook') &&
      !sameConfirmedProviderSession) ||
    metadata?.terminalResumeEligible === false
  const statusTabId = routing?.tabId ?? existing?.tabId ?? getTabIdFromPaneKey(paneKey) ?? undefined
  const statusTerminalHandle = routing?.terminalHandle ?? existing?.terminalHandle
  // A structured writer names its server; a client write keeps the stamp its mirrored row already has.
  const mirroredFromHostId =
    routing?.mirroredFromHostId === null
      ? undefined
      : (routing?.mirroredFromHostId ?? existing?.mirroredFromHostId)
  const registryEntry = state.agentLaunchConfigByPaneKey[paneKey]
  const registryMatched = registryEntryMatchesStatus({
    entry: registryEntry,
    paneKey,
    agentType: identity.agentType,
    tabId: statusTabId,
    terminalHandle: statusTerminalHandle,
    launchToken: metadata?.launchToken,
    providerSession,
    existingProviderSession,
    providerSessionChanged
  })
  const matchedRegistryLaunchConfig = registryMatched ? registryEntry?.launchConfig : undefined
  const retainsResumableRecoveryIdentity = statusRetainsResumableIdentity(
    { agentType: identity.agentType, harness: payload.harness, state: payload.state },
    providerSession
  )
  // Local main's note-or-null or a paired host's frame fact; an OSC update says nothing.
  const launchAttested = ownerLaunchAttested(metadata?.launchConfig, existing, identity.agentType)
  const launchConfigSource = invocationLaunchConfig({
    statement: metadata?.launchConfig,
    launchAttested,
    registry: matchedRegistryLaunchConfig,
    record: state.sleepingAgentSessionsByPaneKey[paneKey],
    agentType: identity.agentType,
    harness: payload.harness,
    providerSession
  })
  const mainAgent = resolveAgentStatusLiveEntryMainAgent(existing, payload, identity.agentType)
  const programStatus =
    payload.programStatus === undefined ? existing?.programStatus : payload.programStatus
  const orcaSessionId = resolveLiveEntryOrcaSessionId(
    existing,
    identity.agentType,
    providerSession,
    routing,
    metadata
  )
  const entry: AgentStatusEntry = {
    state: payload.state,
    workingMode: payload.workingMode,
    ...(payload.commandOnly ? { commandOnly: true as const } : {}),
    prompt: payload.prompt,
    updatedAt,
    // Clockless OSC/launch writes are fresh evidence; never inherit prior observation time.
    ...(timing?.evidenceObservedAt !== undefined
      ? { evidenceObservedAt: timing.evidenceObservedAt }
      : {}),
    ...(metadata?.structuredHostOwned === true ? { structuredHostOwned: true as const } : {}),
    stateStartedAt,
    ...(payload.attentionTurnAt !== undefined ? { attentionTurnAt: payload.attentionTurnAt } : {}),
    stateObservedAt,
    ...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
    ...(payload.personSentAt !== undefined ? { personSentAt: payload.personSentAt } : {}),
    ...(payload.pendingPromptIds && { pendingPromptIds: payload.pendingPromptIds }),
    ...(payload.turnFaultId !== undefined && { turnFaultId: payload.turnFaultId }),
    ...turnEnd,
    agentType: identity.agentType,
    ...(payload.harness ? { harness: payload.harness } : {}),
    ...resolveLiveEntryModel(existing, identity.agentType, payload, clearModel),
    paneKey,
    terminalHandle: statusTerminalHandle,
    worktreeId:
      routing?.worktreeId ??
      existing?.worktreeId ??
      findAgentPaneWorktreeId(state, paneKey) ??
      undefined,
    ...resolveLiveEntryConnection(args, existing),
    // This client's own bytes for a mirrored pane still describe its server's agent.
    ...(mirroredFromHostId ? { mirroredFromHostId } : {}),
    ...replacedHostRow(existing),
    tabId: statusTabId,
    terminalTitle: effectiveTitle,
    stateHistory: history,
    toolName: payload.toolName,
    toolInput: payload.toolInput,
    interactivePrompt: payload.interactivePrompt,
    lastAssistantMessage: payload.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: payload.lastAssistantMessageIsToolOutput,
    ...(lastCompletedAssistantMessage ? { lastCompletedAssistantMessage } : {}),
    orchestration,
    ...(payload.subagentObservation ? { subagentObservation: payload.subagentObservation } : {}),
    ...liveEntryChildFields(existing, payload),
    ...(mainAgent ? { mainAgent } : {}),
    ...(providerSession ? { providerSession } : {}),
    ...(orcaSessionId !== undefined ? { orcaSessionId } : {}),
    ...(launchAttested !== undefined ? { launchAttested } : {}),
    ...(metadata?.terminalResumeEligible === false
      ? { terminalResumeEligible: false as const }
      : {}),
    // A status that reuses the pane's session keeps that session's tmux host.
    ...(metadata?.executionHost === 'shared' ||
    (!metadata?.providerSession && providerSession && existing?.executionHost === 'shared')
      ? { executionHost: 'shared' as const }
      : {}),
    ...(promptInteractionKey ? { promptInteractionKey } : {}),
    ...(payload.restoredUnconfirmed ? { restoredUnconfirmed: true } : {}),
    ...(payload.paneSleep ? { paneSleep: payload.paneSleep } : {}),
    acceptedStatusSeq: (existing?.acceptedStatusSeq ?? 0) + 1,
    ...(payload.observation ? { observation: payload.observation } : {}),
    ...(programStatus ? { programStatus } : {}),
    interrupted: payload.interrupted,
    ...(payload.permissionSettled ? { permissionSettled: true as const } : {}),
    ...resolveLiveEntryBoundary(existing, payload)
  }
  if (!conversation.reset && !providerSessionChanged) {
    entry.workingPromptDigest = inheritedWorkingPrompt(existing, entry)
  }
  entry.firstStateStartedAt = conversationSessionStartedAt(
    entry,
    existing,
    conversation,
    conversation.source
  )
  const facts = deriveAgentStatusLiveFacts({
    state,
    paneKey,
    entry,
    existing,
    launchConfigSource,
    retainsResumableRecoveryIdentity,
    commandCodeNewTurn,
    updatedAt
  })
  return {
    entry,
    conversationSource: conversation.source,
    conversationReset: conversation.reset,
    existing,
    ...facts,
    launchConfigSource,
    providerSession,
    providerSessionChanged,
    registryEntry,
    registryMatched,
    retainsResumableRecoveryIdentity,
    commandCodeNewTurn
  }
}

/** Structured sessions are host-owned rather than terminal PTYs, so provider switches never trigger terminal child suppression. */
function resolveLiveEntryIdentity(
  { payload, routing, metadata, updatedAt }: AgentStatusLiveEntryArgs,
  existing: AgentStatusEntry | undefined
): ReturnType<typeof resolveAgentStatusIdentity> {
  if (metadata?.terminalResumeEligible === false && payload.agentType) {
    return { agentType: payload.agentType, inheritedFromActivePane: false }
  }
  const connectionId =
    routing?.connectionId === undefined ? existing?.connectionId : routing.connectionId
  const sameTerminalOwner =
    existing !== undefined &&
    sameAgentStatusTerminalOwner(
      { connectionId: existing.connectionId ?? null, worktreeId: existing.worktreeId },
      {
        connectionId: connectionId ?? null,
        worktreeId: routing?.worktreeId ?? existing.worktreeId
      }
    )
  return resolveAgentStatusIdentity({
    existing: sameTerminalOwner ? { ...existing, agentPresence: metadata?.paneOwner } : undefined,
    incoming: payload.agentType,
    incomingSession: metadata?.providerSession?.id,
    now: updatedAt
  })
}
