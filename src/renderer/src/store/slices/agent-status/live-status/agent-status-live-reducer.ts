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
    migrationUnsupported,
    aggregateRelevantChange,
    sortRelevantChange
  } = build
  const paneKey = entry.paneKey
  const previousLive = state.agentStatusByPaneKey
  const previousEntry = previousLive.get(paneKey)
  const nextLive = previousLive.replace([[paneKey, entry]])
  const evictedPaneKeys = nextLive.projection.evictionKeys(
    nextLive,
    state.terminalLayoutsByTabId,
    paneKey,
    updatedAt,
    MAX_LIVE_AGENT_STATUSES
  )
  const evictedOrphans = evictedPaneKeys.length > 0
  const evictedEntries = evictedPaneKeys.flatMap((key) => {
    const row = nextLive.get(key)
    return row ? [row] : []
  })
  // Combine incoming updates and evicted-key deletions into one record copy per companion map.
  const launchConfigReplacements: [string, AgentLaunchConfigRegistryEntry | null][] = []
  let launchConfigIncoming: AgentLaunchConfigRegistryEntry | null | undefined
  if (
    registryMatched &&
    registryEntry &&
    providerSession &&
    !agentProviderSessionsEqual(
      entry.agentType,
      registryEntry.identity.providerSession,
      providerSession
    )
  ) {
    launchConfigIncoming = {
      ...registryEntry,
      identity: { ...registryEntry.identity, providerSession }
    }
  }
  // A completed turn, changed provider id or the owner retiring the launch consumes its token.
  if (
    (providerSessionChanged ||
      (entry.state === 'done' && entry.sessionBoundary !== true) ||
      retiresLaunch(previousEntry, entry)) &&
    paneKey in state.agentLaunchConfigByPaneKey
  ) {
    launchConfigIncoming = null
  }
  if (launchConfigIncoming !== undefined) {
    launchConfigReplacements.push([paneKey, launchConfigIncoming])
  }
  for (const key of evictedPaneKeys) {
    if (key !== paneKey && key in state.agentLaunchConfigByPaneKey) {
      launchConfigReplacements.push([key, null])
    }
  }
  const nextLaunchConfigs =
    launchConfigReplacements.length > 0
      ? replaceRecordEntries<AgentLaunchConfigRegistryEntry>(
          state.agentLaunchConfigByPaneKey,
          launchConfigReplacements
        )
      : state.agentLaunchConfigByPaneKey

  const sleepingReplacements: [string, SleepingAgentSessionRecord | null][] = []
  const recordChange = liveResumeRecordChange(existingSleepingRecord, liveRecoveryRecord)
  if (recordChange === 'clear') {
    sleepingReplacements.push([paneKey, null])
  } else if (recordChange) {
    sleepingReplacements.push([paneKey, recordChange.set])
  }
  for (const key of evictedPaneKeys) {
    if (key !== paneKey && key in state.sleepingAgentSessionsByPaneKey) {
      sleepingReplacements.push([key, null])
    }
  }
  const nextSleepingAgentSessions =
    sleepingReplacements.length > 0
      ? replaceRecordEntries<SleepingAgentSessionRecord>(
          state.sleepingAgentSessionsByPaneKey,
          sleepingReplacements
        )
      : state.sleepingAgentSessionsByPaneKey
  nextLive.replace(evictedPaneKeys.map((key) => [key, null] as const))
  const nextConversations = projectConversation(
    state,
    entry,
    undefined,
    undefined,
    build.conversationSource
  )
  const patch: Partial<AppState> = {
    agentStatusByPaneKey: nextLive,
    ...(nextConversations !== state.agentConversationsByPaneKey
      ? { agentConversationsByPaneKey: nextConversations }
      : {}),
    sleepingAgentSessionsByPaneKey: nextSleepingAgentSessions,
    agentLaunchConfigByPaneKey: nextLaunchConfigs,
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
