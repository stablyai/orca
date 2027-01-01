import {
  forgetVisibleTabPicksForEnvironment,
  forgetVisibleTabPicksForWorktree
} from '../navigation/web-session-visible-tab-pick-report'
import {
  latestSessionTabsSnapshotByWorktree,
  replayableSessionTabsSnapshotByWorktree,
  latestReceivedSessionTabsSnapshotByWorktree,
  latestReceivedSessionTabsFrameByEnvironment,
  latestReceivedSessionTabsInventoryFrameByEnvironment,
  sessionTabsPublicationEpochHistoryByWorktree,
  sessionTabsRemovalWatermarkByWorktree,
  sessionTabsRuntimeHistoryByEnvironment,
  trackedSessionTabsWorktreeIdsByEnvironment,
  sessionTabsEnvironmentsByWorktree,
  lastHostTerminalTabCountByWorktree,
  sessionTabsInventoryOmissionsByWorktree,
  hostSessionGroupIdByLocalKey,
  hostSessionTabIdByLocalKey,
  hostSessionTabMappingKeysByEnvironmentAndWorktree,
  markHostSessionTabMappingsChanged,
  hostWorkingClientBoundaryByPaneKey,
  resetReceivedSessionTabsFrameSequence,
  sessionTabsFreshnessKey
} from '../state'
import {
  clearWebRuntimeWakeTerminalRespawnForWorktree,
  clearAllWebRuntimeWakeTerminalRespawn
} from '../../hosted-terminals/restoration/web-runtime-wake-terminal-respawn'
import {
  endWebRuntimeInitialTerminalBootstrap,
  clearWebRuntimeInitialTerminalBootstrapsForEnvironment
} from '../initial-terminal/web-runtime-initial-terminal-bootstrap'
import { clearWebSessionReorderIntentsForWorktree } from '../navigation/web-session-reorder-intent'
import { clearWebSessionCloseIntentsForWorktree } from '../closing/web-session-close-intent'
import {
  forgetMirroredTerminalTabs,
  resetMirroredTerminalTabsForTests
} from '../terminal-handles/mirrored-terminal-tab-index'
import {
  forgetRetiredEpochCensuses,
  resetRetiredEpochCensusesForTests
} from './retired-epoch-census'
import {
  clearWebAgentSessionHandoffsForWorktree,
  clearWebAgentSessionHandoffsForEnvironment
} from '../../hosted-terminals/creation/agent-launch/web-agent-session-handoff'
import {
  clearWebSessionBrowserPlacementsForWorktree,
  clearWebSessionBrowserPlacementsForEnvironment,
  resetWebSessionBrowserPlacementsForTests
} from '../../browser/placement/web-session-browser-placement'
import {
  clearWebSessionTerminalPlacementsForWorktree,
  clearWebSessionTerminalPlacementsForEnvironment
} from '../../hosted-terminals/placement/web-session-terminal-placement'
import { clearHostSessionMirrorHydration } from '../hydration/host-session-mirror-hydration'
import { clearHostMirrorHandleGapVerdictsForEnvironment } from '@/lib/agent-session/resume/host-mirror-handle-gap-wait'
import { createBoundedGenerationMap } from '@/lib/bounded-generation-map'
import { clearHostSessionTabIdMappings } from '../identity/tracking-mappings'
import { untrackWebSessionTabsWorktree, removeWebSessionTabsEnvironment } from './tracking'
import {
  clearDirectlyOpenedChats,
  clearDirectlyOpenedChatsForWorktree
} from './directly-opened-chat-tabs'
import { clearPendingBrowserActivity } from '../frame-drawn/frame-drawn-browser-activity'
import {
  clearPendingFrameDrawnFollow,
  clearPendingFrameDrawnFollowsForEnvironment,
  resetPendingFrameDrawnFollowsForTests
} from '../frame-drawn/frame-drawn-follow-intent'
import {
  clearUnboundAbsenceRecheckStateForEnvironment,
  clearUnboundAbsenceRecheckStateForWorktree,
  resetUnboundAbsenceRecheckStateForTests
} from '@/runtime/hosted-terminals/recovery/panes/web-session-unbound-absence-recheck'

const sessionTabsTrackingGenerations = createBoundedGenerationMap(512)

/** Null until the host has sent a frame for the worktree: unknown is not zero. */
export function getLastKnownHostTerminalTabCount(
  environmentId: string,
  worktreeId: string
): number | null {
  return (
    lastHostTerminalTabCountByWorktree.get(sessionTabsFreshnessKey(environmentId, worktreeId)) ??
    null
  )
}

export function getLatestWebSessionTabsPublicationEpoch(
  environmentId: string,
  worktreeId: string
): string | null {
  return (
    latestSessionTabsSnapshotByWorktree.get(sessionTabsFreshnessKey(environmentId, worktreeId))
      ?.publicationEpoch ?? null
  )
}

/** The host's latest frame says the user closed this workspace's last terminal. */
export function hostSaysUserEmptiedWorktree(environmentId: string, worktreeId: string): boolean {
  return (
    latestSessionTabsSnapshotByWorktree.get(sessionTabsFreshnessKey(environmentId, worktreeId))
      ?.emptiedByUser === true
  )
}

export function resetWebSessionTabsSnapshotFreshnessForTests(): void {
  clearDirectlyOpenedChats(() => true)
  latestSessionTabsSnapshotByWorktree.clear()
  replayableSessionTabsSnapshotByWorktree.clear()
  latestReceivedSessionTabsSnapshotByWorktree.clear()
  sessionTabsRuntimeHistoryByEnvironment.clear()
  sessionTabsPublicationEpochHistoryByWorktree.clear()
  latestReceivedSessionTabsFrameByEnvironment.clear()
  latestReceivedSessionTabsInventoryFrameByEnvironment.clear()
  sessionTabsRemovalWatermarkByWorktree.clear()
  trackedSessionTabsWorktreeIdsByEnvironment.clear()
  sessionTabsEnvironmentsByWorktree.clear()
  resetReceivedSessionTabsFrameSequence()
  lastHostTerminalTabCountByWorktree.clear()
  sessionTabsInventoryOmissionsByWorktree.clear()
  hostSessionGroupIdByLocalKey.clear()
  hostSessionTabIdByLocalKey.clear()
  hostSessionTabMappingKeysByEnvironmentAndWorktree.clear()
  markHostSessionTabMappingsChanged()
  hostWorkingClientBoundaryByPaneKey.clear()
  sessionTabsTrackingGenerations.reset()
  resetWebSessionBrowserPlacementsForTests()
  resetRetiredEpochCensusesForTests()
  resetMirroredTerminalTabsForTests()
  clearPendingBrowserActivity()
  resetPendingFrameDrawnFollowsForTests()
  resetUnboundAbsenceRecheckStateForTests()
}

export function clearWebSessionTabsTrackingForWorktree(
  environmentId: string,
  worktreeId: string
): void {
  const key = sessionTabsFreshnessKey(environmentId, worktreeId)
  clearDirectlyOpenedChatsForWorktree(environmentId, worktreeId)
  latestSessionTabsSnapshotByWorktree.delete(key)
  replayableSessionTabsSnapshotByWorktree.delete(key)
  forgetRetiredEpochCensuses((candidate) => candidate === key)
  // Retain receipt/removal boundaries after clearing live view; they distinguish delayed predecessors from live republication.
  untrackWebSessionTabsWorktree(environmentId, worktreeId)
  removeWebSessionTabsEnvironment(environmentId, worktreeId)
  lastHostTerminalTabCountByWorktree.delete(key)
  sessionTabsInventoryOmissionsByWorktree.delete(key)
  clearWebRuntimeWakeTerminalRespawnForWorktree(worktreeId)
  endWebRuntimeInitialTerminalBootstrap(environmentId, worktreeId)
  clearWebSessionReorderIntentsForWorktree({ environmentId }, worktreeId)
  clearWebSessionCloseIntentsForWorktree({ environmentId }, worktreeId)
  clearWebAgentSessionHandoffsForWorktree(environmentId, worktreeId)
  clearHostSessionTabIdMappings(environmentId, worktreeId)
  clearWebSessionBrowserPlacementsForWorktree(environmentId, worktreeId)
  clearWebSessionTerminalPlacementsForWorktree(environmentId, worktreeId)
  forgetMirroredTerminalTabs(environmentId, worktreeId)
  forgetVisibleTabPicksForWorktree(environmentId, worktreeId)
  clearPendingBrowserActivity(environmentId, worktreeId)
  clearPendingFrameDrawnFollow(worktreeId)
  clearUnboundAbsenceRecheckStateForWorktree(environmentId, worktreeId)
}

export function clearWebSessionTabsTrackingForEnvironment(environmentId: string): void {
  const trimmedEnvironmentId = environmentId.trim()
  if (!trimmedEnvironmentId) {
    return
  }
  const keyPrefix = `${trimmedEnvironmentId}:`
  clearDirectlyOpenedChats((key) => key.startsWith(keyPrefix))
  sessionTabsTrackingGenerations.advance(trimmedEnvironmentId)
  forgetRetiredEpochCensuses((key) => key.startsWith(keyPrefix))
  for (const key of latestSessionTabsSnapshotByWorktree.keys()) {
    if (key.startsWith(keyPrefix)) {
      latestSessionTabsSnapshotByWorktree.delete(key)
    }
  }
  for (const key of replayableSessionTabsSnapshotByWorktree.keys()) {
    if (key.startsWith(keyPrefix)) {
      replayableSessionTabsSnapshotByWorktree.delete(key)
    }
  }
  for (const key of latestReceivedSessionTabsSnapshotByWorktree.keys()) {
    if (key.startsWith(keyPrefix)) {
      latestReceivedSessionTabsSnapshotByWorktree.delete(key)
    }
  }
  sessionTabsRuntimeHistoryByEnvironment.delete(trimmedEnvironmentId)
  for (const key of sessionTabsPublicationEpochHistoryByWorktree.keys()) {
    if (key.startsWith(keyPrefix)) {
      sessionTabsPublicationEpochHistoryByWorktree.delete(key)
    }
  }
  latestReceivedSessionTabsFrameByEnvironment.delete(trimmedEnvironmentId)
  latestReceivedSessionTabsInventoryFrameByEnvironment.delete(trimmedEnvironmentId)
  forgetVisibleTabPicksForEnvironment(trimmedEnvironmentId)
  for (const key of sessionTabsRemovalWatermarkByWorktree.keys()) {
    if (key.startsWith(keyPrefix)) {
      sessionTabsRemovalWatermarkByWorktree.delete(key)
    }
  }
  trackedSessionTabsWorktreeIdsByEnvironment.delete(trimmedEnvironmentId)
  for (const worktreeId of sessionTabsEnvironmentsByWorktree.keys()) {
    removeWebSessionTabsEnvironment(trimmedEnvironmentId, worktreeId)
  }
  for (const key of lastHostTerminalTabCountByWorktree.keys()) {
    if (key.startsWith(keyPrefix)) {
      lastHostTerminalTabCountByWorktree.delete(key)
    }
  }
  for (const key of sessionTabsInventoryOmissionsByWorktree.keys()) {
    if (key.startsWith(keyPrefix)) {
      sessionTabsInventoryOmissionsByWorktree.delete(key)
    }
  }
  const mappingKeysByWorktree =
    hostSessionTabMappingKeysByEnvironmentAndWorktree.get(trimmedEnvironmentId)
  if (mappingKeysByWorktree) {
    for (const mappingKeys of mappingKeysByWorktree.values()) {
      for (const mappingKey of mappingKeys) {
        hostSessionTabIdByLocalKey.delete(mappingKey)
        hostSessionGroupIdByLocalKey.delete(mappingKey)
      }
    }
    hostSessionTabMappingKeysByEnvironmentAndWorktree.delete(trimmedEnvironmentId)
    markHostSessionTabMappingsChanged()
  }
  clearWebAgentSessionHandoffsForEnvironment(trimmedEnvironmentId)
  clearWebSessionBrowserPlacementsForEnvironment(trimmedEnvironmentId)
  clearWebSessionTerminalPlacementsForEnvironment(trimmedEnvironmentId)
  clearHostSessionMirrorHydration(trimmedEnvironmentId)
  clearHostMirrorHandleGapVerdictsForEnvironment(trimmedEnvironmentId)
  clearAllWebRuntimeWakeTerminalRespawn()
  clearWebRuntimeInitialTerminalBootstrapsForEnvironment(trimmedEnvironmentId)
  forgetMirroredTerminalTabs(trimmedEnvironmentId)
  clearPendingBrowserActivity(trimmedEnvironmentId)
  clearPendingFrameDrawnFollowsForEnvironment(trimmedEnvironmentId)
  clearUnboundAbsenceRecheckStateForEnvironment(trimmedEnvironmentId)
}

export function getWebSessionTabsTrackingGeneration(environmentId: string): number {
  const key = environmentId.trim()
  return sessionTabsTrackingGenerations.get(key)
}
