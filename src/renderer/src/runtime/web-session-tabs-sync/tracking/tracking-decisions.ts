import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  latestSessionTabsSnapshotByWorktree,
  replayableSessionTabsSnapshotByWorktree,
  type SessionTabsStreamEvent,
  sessionTabsFreshnessKey
} from '../state'
import {
  acceptSessionTabsRuntimeId,
  isRetiredSessionTabsPublicationEpoch,
  isHeadlessMergeSessionTabsPublication,
  noteSessionTabsPublicationEpoch,
  sameSessionTabsPublicationLineage
} from './publisher-identity-fences'

import {
  rememberHostTerminalTabCount,
  trackWebSessionTabsWorktree,
  recordAcceptedWebSessionTabsEnvironment
} from './tracking'
import { clearWebSessionTabsTrackingForWorktree } from './tracking-lifecycle'
import { queueAcceptedWebSessionTerminalSnapshot } from '../terminal-handles/web-session-terminal-handle-events'
import { shouldAutoCreateInitialTerminal } from '@/lib/workspace/activation/initial-surface/initial-terminal'
import { useAppStore } from '@/store/index'
import { sessionTabsFrameOtherOwner } from '../identity/session-tabs-frame-owner'
import { pairedMachineBrowserAudioPatch } from '../identity/paired-machine-browser-audio'
import { pairedMachineBrowserLoadErrorChanges } from '../identity/paired-machine-browser-load-errors'
import { hostSnapshotAffirmsWorktreeContents } from '../../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'

/** A frame's fate, paired with whether that fate is host evidence for the worktree. */
export type WebSessionTabsSnapshotDecision = {
  readonly apply: boolean
  readonly settlesHostMirror: boolean
}

const WEB_SESSION_TABS_FRAME_APPLIED = {
  apply: true,
  settlesHostMirror: true
} as const satisfies WebSessionTabsSnapshotDecision
export const WEB_SESSION_TABS_FRAME_OUTRANKED = {
  apply: false,
  settlesHostMirror: true
} as const satisfies WebSessionTabsSnapshotDecision
const WEB_SESSION_TABS_FRAME_UNMIRRORED = {
  apply: false,
  settlesHostMirror: false
} as const satisfies WebSessionTabsSnapshotDecision

function isHostMirroredWorktree(worktreeId: string): boolean {
  return worktreeId !== FLOATING_TERMINAL_WORKTREE_ID
}

export function shouldApplyWebSessionTabsSnapshot(
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  runtimeId?: string
): boolean {
  return decideWebSessionTabsSnapshot(snapshot, environmentId, runtimeId).apply
}

export function decideWebSessionTabsSnapshot(
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  runtimeId?: string
): WebSessionTabsSnapshotDecision {
  if (runtimeId && !acceptSessionTabsRuntimeId(environmentId, runtimeId)) {
    return WEB_SESSION_TABS_FRAME_OUTRANKED
  }
  // Before removal too: a non-owner's retraction must not clear the owner's rows. Settles like an
  // outranked frame so that host's own inventory still hydrates.
  const otherOwner = sessionTabsFrameOtherOwner(
    useAppStore.getState(),
    environmentId,
    snapshot.worktree
  )
  if (otherOwner) {
    takePairedMachineBrowserState(snapshot, environmentId, otherOwner)
    return WEB_SESSION_TABS_FRAME_OUTRANKED
  }
  const key = sessionTabsFreshnessKey(environmentId, snapshot.worktree)
  if ((snapshot as { removed?: unknown }).removed === true) {
    // Why: removed worktrees can stop publishing, so clean up their tracking now instead of waiting for a replacement snapshot that may never arrive.
    // Retraction does not retire the live publisher; its same-epoch republication must return. receivedFrame fences delayed predecessors instead.
    clearWebSessionTabsTrackingForWorktree(environmentId, snapshot.worktree)
    queueAcceptedWebSessionTerminalSnapshot(snapshot, environmentId)
    return WEB_SESSION_TABS_FRAME_APPLIED
  }
  if (!isHostMirroredWorktree(snapshot.worktree)) {
    // Why: a remote empty same-id snapshot would delete the user's local floating tabs.
    return WEB_SESSION_TABS_FRAME_UNMIRRORED
  }
  const current = latestSessionTabsSnapshotByWorktree.get(key)
  const sameVersion =
    current?.publicationEpoch === snapshot.publicationEpoch &&
    current.snapshotVersion === snapshot.snapshotVersion
  const follows = snapshot.navigationIntent === 'follow'
  if (sameVersion && follows && current.followApplied) {
    return WEB_SESSION_TABS_FRAME_OUTRANKED
  }
  // Ordinary publication can project a new selection before its one-shot follow arrives.
  const unconsumedFollow = sameVersion && follows && !current.followApplied
  const currentSharesPublicationLineage = Boolean(
    current &&
    sameSessionTabsPublicationLineage(current.publicationEpoch, snapshot.publicationEpoch)
  )
  const currentIsHeadlessMerge = current
    ? isHeadlessMergeSessionTabsPublication(current.publicationEpoch)
    : false
  const comparePublicationVersions =
    currentSharesPublicationLineage &&
    (currentIsHeadlessMerge || !isHeadlessMergeSessionTabsPublication(snapshot.publicationEpoch))
  if (
    isRetiredSessionTabsPublicationEpoch(key, snapshot.publicationEpoch) &&
    !currentSharesPublicationLineage
  ) {
    return WEB_SESSION_TABS_FRAME_OUTRANKED
  }
  const replayable = replayableSessionTabsSnapshotByWorktree.get(key)
  const isExactCurrentReplay = Boolean(
    current &&
    replayable &&
    current.publicationEpoch === replayable.publicationEpoch &&
    current.snapshotVersion === replayable.snapshotVersion &&
    snapshot.publicationEpoch === replayable.publicationEpoch &&
    snapshot.snapshotVersion === replayable.snapshotVersion
  )
  // Why: reject stale snapshots only within an epoch; host restarts create a new epoch.
  if (
    current &&
    comparePublicationVersions &&
    sameSessionTabsPublicationLineage(current.publicationEpoch, snapshot.publicationEpoch) &&
    snapshot.snapshotVersion <= current.snapshotVersion &&
    !isExactCurrentReplay &&
    !unconsumedFollow
  ) {
    return WEB_SESSION_TABS_FRAME_OUTRANKED
  }
  rememberHostTerminalTabCount(environmentId, snapshot)
  replayableSessionTabsSnapshotByWorktree.delete(key)
  // Unpublished frames affirm no takeover: apply terminal reconciliation but do not note a new publisher (host-session-snapshot-authority.ts).
  if (hostSnapshotAffirmsWorktreeContents(snapshot)) {
    noteSessionTabsPublicationEpoch(key, snapshot.publicationEpoch)
  }
  latestSessionTabsSnapshotByWorktree.set(key, {
    publicationEpoch: snapshot.publicationEpoch,
    snapshotVersion: snapshot.snapshotVersion,
    ...(follows || (sameVersion && current.followApplied) ? { followApplied: true as const } : {})
  })
  trackWebSessionTabsWorktree(environmentId, snapshot.worktree)
  recordAcceptedWebSessionTabsEnvironment(environmentId, snapshot)
  // Why: a mounted mirror that exhausted bounded polling needs fresh host evidence without subscribing to every store write.
  queueAcceptedWebSessionTerminalSnapshot(snapshot, environmentId)
  return WEB_SESSION_TABS_FRAME_APPLIED
}

export function shouldBootstrapInitialWebRuntimeTerminal(args: {
  event: SessionTabsStreamEvent
  activeWorktreeId: string
  requestedInitialTerminal: boolean
  snapshotIsFresh: boolean
  localTerminalCount: number
  hasPersistedTerminalState: boolean
  /** No earlier frame in this subscription affirmed the worktree's contents. */
  firstHostAnswer: boolean
}): boolean {
  return (
    args.snapshotIsFresh &&
    // Why the second arm: after an "ask me later" snapshot, the host's real answer arrives as an update.
    (args.event.type === 'snapshot' || (args.event.type === 'updated' && args.firstHostAnswer)) &&
    // Synthesized unpublished means ask later; seeding can duplicate panes a restarting host will republish.
    hostSnapshotAffirmsWorktreeContents(args.event) &&
    !args.event.initialSurfaceLaunch &&
    args.event.tabs.length === 0 &&
    // Use local seeder semantics remotely too: missing means never initialized, explicit empty means user-closed-last-terminal (STA-6173).
    shouldAutoCreateInitialTerminal(args.localTerminalCount, args.hasPersistedTerminalState) &&
    !args.requestedInitialTerminal &&
    args.activeWorktreeId === args.event.worktree
  )
}

export function shouldRespawnWebRuntimeTerminalAfterWake(args: {
  event: SessionTabsStreamEvent
  activeWorktreeId: string
  requestedRespawnAfterWake: boolean
  snapshotIsFresh: boolean
  localTerminalCount: number
  hasLiveLocalPty: boolean
  skipWakeRespawn?: boolean
}): boolean {
  if (
    !args.snapshotIsFresh ||
    args.requestedRespawnAfterWake ||
    args.skipWakeRespawn === true ||
    args.localTerminalCount === 0 ||
    args.hasLiveLocalPty ||
    (args.event.type !== 'snapshot' && args.event.type !== 'updated')
  ) {
    return false
  }
  if (args.activeWorktreeId !== args.event.worktree) {
    return false
  }
  const hostTerminalTabCount = args.event.tabs.filter((tab) => tab.type === 'terminal').length
  return hostTerminalTabCount === 0
}

export function shouldSyncRuntimeSessionTabs(args: {
  activeWorktreeId?: string | null
  activeWorktreeRuntimeEnvironmentId?: string | null
  workspaceSessionReady: boolean
}): boolean {
  const environmentId = args.activeWorktreeRuntimeEnvironmentId?.trim()
  if (!environmentId || !args.workspaceSessionReady) {
    return false
  }
  return Boolean(args.activeWorktreeId?.trim())
}

export function shouldSyncAllRuntimeSessionTabs(args: {
  activeRuntimeEnvironmentId: string | null | undefined
  workspaceSessionReady: boolean
}): boolean {
  const environmentId = args.activeRuntimeEnvironmentId?.trim()
  return Boolean(environmentId && args.workspaceSessionReady)
}

/** After the deciding batch: a store write inside it would be overwritten by that batch's patch. */
function takePairedMachineBrowserState(
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  ownerEnvironmentId: string
): void {
  queueMicrotask(() => {
    const patch = pairedMachineBrowserAudioPatch(
      useAppStore.getState(),
      snapshot,
      environmentId,
      ownerEnvironmentId
    )
    if (patch) {
      useAppStore.setState(patch)
    }
    const state = useAppStore.getState()
    for (const [pageId, loadError] of pairedMachineBrowserLoadErrorChanges(
      state,
      snapshot,
      environmentId,
      ownerEnvironmentId
    )) {
      state.updateBrowserPageState(pageId, { loadError })
    }
  })
}
