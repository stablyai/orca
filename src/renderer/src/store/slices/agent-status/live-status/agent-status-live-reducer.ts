import type { SleepingAgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { projectAgentPaneConversation } from '../conversation/agent-pane-conversation'
import type { AppState } from '../../../types'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { MAX_LIVE_AGENT_STATUSES } from './agent-status-capacity-eviction'
import type { AgentLaunchConfigRegistryEntry } from '../contracts/agent-status-contract'
import type { AgentStatusLiveEntryBuild } from './agent-status-live-entry-contract'
import { agentProviderSessionsEqual } from '../../../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { liveResumeRecordChange } from '../../../../../../shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import { retiresLaunch } from '../launch-config/agent-status-launch-config'
import { agentTypeToIconAgent } from '../../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import { sameAgentIdentity } from '../../../../../../shared/agent-status/title/agent-title-owner'
import type { PaneForegroundAgentEntry } from '../pane-authority/pane-foreground-agent'

export type AgentStatusLiveUpdateReduction = {
  patch: Partial<AppState>
  /** Rows the cap dropped, so freshness can move its cached minimum without a full rescan. */
  evictedEntries: AgentStatusEntry[]
}

export function reduceAgentStatusLiveUpdate(
  state: AppState,
  build: AgentStatusLiveEntryBuild,
  updatedAt: number,
  projectConversation = projectAgentPaneConversation
): AgentStatusLiveUpdateReduction {
  const {
    entry,
    existingSleepingRecord,
    liveRecoveryRecord,
    registryEntry,
    registryMatched,
    providerSession,
    providerSessionChanged,
    conversationReset,
    migrationUnsupported,
    aggregateRelevantChange,
    sortRelevantChange
  } = build
  const paneKey = entry.paneKey
  const previousLive = state.agentStatusByPaneKey
  let launchConfig: AgentLaunchConfigRegistryEntry | null | undefined
  if (
    (providerSessionChanged ||
      (entry.state === 'done' && entry.sessionBoundary !== true) ||
      retiresLaunch(previousLive.get(paneKey), entry)) &&
    paneKey in state.agentLaunchConfigByPaneKey
  ) {
    launchConfig = null
  } else if (
    registryMatched &&
    registryEntry &&
    providerSession &&
    !agentProviderSessionsEqual(
      entry.agentType,
      registryEntry.identity.providerSession,
      providerSession
    )
  ) {
    launchConfig = { ...registryEntry, identity: { ...registryEntry.identity, providerSession } }
  }
  const recordChange = liveResumeRecordChange(
    existingSleepingRecord,
    liveRecoveryRecord,
    entry,
    conversationReset
  )
  const nextLive = previousLive.replace([[paneKey, entry]])
  const evictedPaneKeys = nextLive.projection.evictionKeys(
    nextLive,
    state.terminalLayoutsByTabId,
    paneKey,
    updatedAt,
    MAX_LIVE_AGENT_STATUSES,
    state.activeWorktreeId
  )
  const evictedOrphans = evictedPaneKeys.length > 0
  const evictedEntries = evictedPaneKeys.flatMap((key) => {
    const row = nextLive.get(key)
    return row ? [row] : []
  })
  // Preserve resume/launch records for placed panes evicted over capacity; only drop records for unplaced/dead panes.
  const evictedUnplacedPaneKeys = evictedOrphans
    ? evictedPaneKeys.filter(
        (key) => !nextLive.projection.isLivePaneKey(key, state.terminalLayoutsByTabId)
      )
    : evictedPaneKeys
  const launchConfigReplacements = paneRecordReplacements(
    state.agentLaunchConfigByPaneKey,
    paneKey,
    launchConfig,
    evictedUnplacedPaneKeys
  )
  const sleepingRecordReplacements = paneRecordReplacements<SleepingAgentSessionRecord>(
    state.sleepingAgentSessionsByPaneKey,
    paneKey,
    recordChange === 'clear' ? null : recordChange?.set,
    evictedUnplacedPaneKeys
  )
  nextLive.replace(evictedPaneKeys.map((key) => [key, null] as const))
  const nextConversations = projectConversation(
    state,
    entry,
    undefined,
    undefined,
    build.conversationSource
  )
  const incomingIconAgent = agentTypeToIconAgent(entry.agentType)
  const currentForeground = state.paneForegroundAgentByPaneKey[paneKey]
  const foregroundReplacement: PaneForegroundAgentEntry | null | undefined =
    !entry.restoredUnconfirmed &&
    entry.state !== 'done' &&
    incomingIconAgent &&
    currentForeground?.agent &&
    !sameAgentIdentity(currentForeground.agent, incomingIconAgent)
      ? currentForeground.routingRevoked === true
        ? { agent: null, routingRevoked: true, shellForeground: false }
        : null
      : undefined
  const patch: Partial<AppState> = {
    agentStatusByPaneKey: nextLive,
    ...(foregroundReplacement !== undefined
      ? {
          paneForegroundAgentByPaneKey: replaceRecordEntries<PaneForegroundAgentEntry>(
            state.paneForegroundAgentByPaneKey,
            [[paneKey, foregroundReplacement]]
          )
        }
      : {}),
    ...(nextConversations !== state.agentConversationsByPaneKey
      ? { agentConversationsByPaneKey: nextConversations }
      : {}),
    sleepingAgentSessionsByPaneKey: sleepingRecordReplacements
      ? replaceRecordEntries(state.sleepingAgentSessionsByPaneKey, sleepingRecordReplacements)
      : state.sleepingAgentSessionsByPaneKey,
    agentLaunchConfigByPaneKey: launchConfigReplacements
      ? replaceRecordEntries(state.agentLaunchConfigByPaneKey, launchConfigReplacements)
      : state.agentLaunchConfigByPaneKey,
    migrationUnsupportedByPtyId: migrationUnsupported.next,
    agentStatusEpoch:
      aggregateRelevantChange || migrationUnsupported.changed || evictedOrphans
        ? state.agentStatusEpoch + 1
        : state.agentStatusEpoch,
    sortEpoch:
      sortRelevantChange || migrationUnsupported.changed || evictedOrphans
        ? state.sortEpoch + 1
        : state.sortEpoch
  }
  return { patch, evictedEntries }
}

function paneRecordReplacements<V>(
  record: Record<string, V>,
  paneKey: string,
  incoming: V | null | undefined,
  evictedPaneKeys: readonly string[]
): [string, V | null][] | undefined {
  let replacements: [string, V | null][] | undefined
  if (incoming !== undefined) {
    replacements = [[paneKey, incoming]]
  }
  for (const key of evictedPaneKeys) {
    if (Object.prototype.propertyIsEnumerable.call(record, key)) {
      replacements ??= []
      replacements.push([key, null])
    }
  }
  return replacements
}
