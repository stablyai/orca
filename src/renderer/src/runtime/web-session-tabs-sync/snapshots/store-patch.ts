import { retireRemovedNativeChatTabs } from '@/components/native-chat/session/native-chat-removed-tab-retirement'
import {
  markStructuredAgentSessionLaunchesPublished,
  publishedStructuredSessions
} from '@/lib/agent-session/launch/structured-agent-session-launch-publication'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { AppState } from '../../../store/types'
import { useAppStore } from '../../../store/index'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { normalizeTurnCompletedAtField } from '../../../../../shared/agent-status/contracts/agent-status-field-normalization'
import { isSeenHostReplay } from '@/hooks/ipc-events/agent-status/agent-status-routing'
import { isClientAuthoritativeAgentStatusPane } from '@/components/terminal-pane/agent-status/renderer-owned-agent-status-registry'
import { observeAgentHookCompletionForNotification } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { remapHostAgentStatus } from '../agent-status/agent-status-primitives'
import { agentStatusEntryEqual } from './state-equality-core'
import {
  HOST_WORKING_CLIENT_BOUNDARY_LIMIT,
  hostWorkingClientBoundaryByPaneKey,
  type WebSessionTabsSyncState
} from '../state'
import {
  HOST_MIRROR_BULK_RESYNC_WORKSPACE_THRESHOLD,
  markHostMirrorPatchFullResync
} from './scoped-patch-annotation'
import { reportVisibleTabPickToHost } from '../navigation/web-session-visible-tab-pick-report'
import {
  createHostSessionMirrorSettle,
  type HostSessionMirrorPatchVerdict,
  type HostSessionMirrorSettle
} from '../hydration/mirror-settle'
import { recordAgentFinishDropped } from '@/attention/agent-finish-drop-breadcrumb'
import { recordDraft } from '@/store/record-transitions/keyed-record-transitions'
import {
  isWakeAttentionEdge,
  mirrorNotificationPayload,
  type MirrorCompletionNotification
} from './wake-attention-edge'
import { prepareSessionMirrorAttention } from '../subscriptions/session-mirror-attention-wake'
import {
  rememberSilentAttention,
  retainedSilentAttention
} from '../subscriptions/silent-mirror-attention'

/** Commit a reconciliation patch and return a receipt for its host evidence. */
export function applyWebSessionTabsStorePatch(
  buildPatch: (
    state: AppState,
    changedAgentPaneKeys: Set<string>
  ) => WebSessionTabsSyncState | Partial<WebSessionTabsSyncState>,
  hostMirrorVerdict: HostSessionMirrorPatchVerdict,
  agentStatusSnapshots?: RuntimeMobileSessionTabsResult | readonly RuntimeMobileSessionTabsResult[],
  allowCompletionNotification: MirrorCompletionNotification = false,
  affectedWorkspaces = hostMirrorVerdict.frames
    .filter(({ decision }) => decision.apply)
    .map(({ worktreeId }) => worktreeId)
): HostSessionMirrorSettle {
  let mirroredAgentStatusChanged = false
  const bootstrap = allowCompletionNotification === 'bootstrap'
  const replay = allowCompletionNotification === 'replay'
  const attention = prepareSessionMirrorAttention(hostMirrorVerdict, allowCompletionNotification)
  const silent: Parameters<typeof rememberSilentAttention>[] = []
  const acceptedNotificationStatuses: Parameters<
    typeof observeAgentHookCompletionForNotification
  >[0][] = []

  const runStorePatch = (
    state: AppState,
    changedAgentPaneKeys: Set<string>
  ): WebSessionTabsSyncState | Partial<WebSessionTabsSyncState> => {
    const patch = buildPatch(state, changedAgentPaneKeys)
    const authoritativeBulk =
      hostMirrorVerdict.fullInventory?.authoritative === true &&
      affectedWorkspaces.length >= HOST_MIRROR_BULK_RESYNC_WORKSPACE_THRESHOLD
    markHostMirrorPatchFullResync(state, patch, { authoritativeBulk })
    mirroredAgentStatusChanged = patch !== state && Object.hasOwn(patch, 'agentStatusByPaneKey')
    if (agentStatusSnapshots) {
      const nextAgentStatuses = patch.agentStatusByPaneKey ?? state.agentStatusByPaneKey
      const snapshots = Array.isArray(agentStatusSnapshots)
        ? agentStatusSnapshots
        : [agentStatusSnapshots]
      for (const snapshot of snapshots) {
        const frame = attention.bySource.get(snapshot)
        for (const surface of snapshot.tabs) {
          if (surface.type !== 'terminal') {
            continue
          }
          const remapped = remapHostAgentStatus(surface, snapshot.worktree)
          const accepted = remapped ? nextAgentStatuses.get(remapped.paneKey) : undefined
          const priorRow = remapped ? state.agentStatusByPaneKey.get(remapped.paneKey) : undefined
          const turnCompletedAt = remapped
            ? normalizeTurnCompletedAtField(surface.turnCompletedAt, remapped.state)
            : undefined
          if (remapped?.state === 'done' && turnCompletedAt === undefined) {
            hostWorkingClientBoundaryByPaneKey.delete(remapped.paneKey)
          }
          // Client OSC owns display state; the host hook stream carries background-turn stamps.
          const clientOwnedNotification = Boolean(
            remapped &&
            isClientAuthoritativeAgentStatusPane(remapped.paneKey) &&
            (remapped.state === 'working' || turnCompletedAt !== undefined)
          )
          if (
            !remapped ||
            (!clientOwnedNotification &&
              (!accepted || accepted === priorRow || !agentStatusEntryEqual(accepted, remapped)))
          ) {
            continue
          }
          const notificationStatus = clientOwnedNotification ? remapped : accepted
          // Why: an unverifiable `done` restates an earlier turn or none, never a completion.
          if (!notificationStatus) {
            continue
          }
          if (notificationStatus.state === 'done' && notificationStatus.restoredUnconfirmed) {
            recordAgentFinishDropped('restored-unconfirmed', {
              workspaceId: notificationStatus.worktreeId ?? snapshot.worktree,
              paneKey: notificationStatus.paneKey
            })
            continue
          }
          const currentClientStateStartedAt = clientOwnedNotification
            ? priorRow?.stateStartedAt
            : undefined
          let localStateStartedAt = currentClientStateStartedAt
          if (
            clientOwnedNotification &&
            notificationStatus.state === 'working' &&
            currentClientStateStartedAt !== undefined
          ) {
            if (turnCompletedAt === undefined) {
              const retainedBoundary = hostWorkingClientBoundaryByPaneKey.get(
                notificationStatus.paneKey
              )
              if (
                !retainedBoundary ||
                retainedBoundary.hostStateStartedAt !== notificationStatus.stateStartedAt ||
                retainedBoundary.hostPrompt !== notificationStatus.prompt ||
                retainedBoundary.stamped
              ) {
                hostWorkingClientBoundaryByPaneKey.delete(notificationStatus.paneKey)
                hostWorkingClientBoundaryByPaneKey.set(notificationStatus.paneKey, {
                  hostStateStartedAt: notificationStatus.stateStartedAt,
                  hostPrompt: notificationStatus.prompt,
                  clientStateStartedAt: currentClientStateStartedAt,
                  stamped: false
                })
                if (hostWorkingClientBoundaryByPaneKey.size > HOST_WORKING_CLIENT_BOUNDARY_LIMIT) {
                  const oldestPaneKey = hostWorkingClientBoundaryByPaneKey.keys().next().value
                  if (oldestPaneKey !== undefined) {
                    hostWorkingClientBoundaryByPaneKey.delete(oldestPaneKey)
                  }
                }
              }
            } else {
              const retainedBoundary = hostWorkingClientBoundaryByPaneKey.get(
                notificationStatus.paneKey
              )
              if (
                retainedBoundary?.hostStateStartedAt === notificationStatus.stateStartedAt &&
                retainedBoundary.hostPrompt === notificationStatus.prompt
              ) {
                localStateStartedAt = retainedBoundary.clientStateStartedAt
                retainedBoundary.stamped = true
              }
            }
          }
          const knownPane =
            priorRow !== undefined &&
            priorRow.worktreeId === notificationStatus.worktreeId &&
            priorRow.connectionId === notificationStatus.connectionId &&
            !priorRow.restoredUnconfirmed
          const backgroundUpdate = allowCompletionNotification === 'background-update' && knownPane
          const transition =
            !notificationStatus.restoredUnconfirmed &&
            isWakeAttentionEdge(priorRow, notificationStatus)
          const hostRow = surface.agentStatus
          const retained =
            hostRow && retainedSilentAttention(frame, hostRow.paneKey, priorRow, notificationStatus)
          const match = transition && hostRow && attention.matchTransition(hostRow, knownPane)
          const wakeEdge = match === 'attested' || (transition && backgroundUpdate)
          const notifyCompletion =
            match !== 'stale' &&
            !retained &&
            ((allowCompletionNotification === true && (knownPane || clientOwnedNotification)) ||
              backgroundUpdate ||
              wakeEdge ||
              (!replay &&
                knownPane &&
                !clientOwnedNotification &&
                !isSeenHostReplay(
                  {
                    isReplay: true,
                    stateStartedAt: notificationStatus.stateStartedAt,
                    turnCompletedAt,
                    turnEndedAt: notificationStatus.turnEndedAt
                  },
                  notificationStatus.state,
                  priorRow
                )))
          if (!notifyCompletion && notificationStatus.state !== 'working') {
            if (frame && hostRow && (transition || retained) && !clientOwnedNotification) {
              silent.push([frame, hostRow.paneKey, notificationStatus, bootstrap, retained])
            }
            if (notificationStatus.state === 'done') {
              recordAgentFinishDropped('host-replay-skipped', {
                workspaceId: notificationStatus.worktreeId ?? snapshot.worktree,
                paneKey: notificationStatus.paneKey
              })
            }
            continue
          }
          acceptedNotificationStatuses.push({
            paneKey: notificationStatus.paneKey,
            worktreeId: notificationStatus.worktreeId ?? snapshot.worktree,
            ...(!notifyCompletion ? { seedOnly: true as const } : {}),
            ...(wakeEdge ? { hostAttestedEdge: true as const } : {}),
            ...(frame && hostRow && transition && !wakeEdge && notificationStatus.state !== 'done'
              ? {
                  onUnannouncedAttention: () =>
                    rememberSilentAttention(frame, hostRow.paneKey, notificationStatus, false)
                }
              : {}),
            payload: {
              ...mirrorNotificationPayload(notificationStatus, turnCompletedAt),
              ...(clientOwnedNotification ? { localStateStartedAt } : {})
            }
          })
        }
      }
    }
    const nextTabsByWorktree = patch.unifiedTabsByWorktree ?? state.unifiedTabsByWorktree
    for (const key of new Set(affectedWorkspaces)) {
      retireRemovedNativeChatTabs(state.unifiedTabsByWorktree, nextTabsByWorktree, key, state)
    }
    return patch
  }

  useAppStore.getState().updateAgentStatusState(runStorePatch)
  for (const evidence of silent) {
    rememberSilentAttention(...evidence)
  }

  for (const frame of hostMirrorVerdict.frames) {
    const { environmentId, source, decision } = frame
    if (decision.apply && source) {
      markStructuredAgentSessionLaunchesPublished(
        toRuntimeExecutionHostId(environmentId),
        publishedStructuredSessions([source])
      )
      reportVisibleTabPickToHost(environmentId, source)
    }
  }
  const settleHostMirror = createHostSessionMirrorSettle(hostMirrorVerdict)
  try {
    if (mirroredAgentStatusChanged) {
      useAppStore.getState().scheduleAgentStatusFreshness()
    }
    attention.commit()
    for (const status of acceptedNotificationStatuses) {
      observeAgentHookCompletionForNotification(status)
    }
  } catch (error) {
    console.warn('[web-session-tabs-sync] post-patch bookkeeping failed:', error)
  }
  return settleHostMirror
}

/** Drop committed-slept remote PTYs from mirrored live-activity state in one store write. */
export function applySleptRemoteMirroredPtyDrops(
  dropsByWorktree: ReadonlyMap<string, ReadonlySet<string>>
): void {
  if (dropsByWorktree.size === 0) {
    return
  }
  useAppStore.setState((current) => {
    const draft = recordDraft(current.ptyIdsByTabId)
    for (const [worktreeId, slept] of dropsByWorktree) {
      const scopedTabs = current.tabsByWorktree[worktreeId]
      if (!scopedTabs || scopedTabs.length === 0 || slept.size === 0) {
        continue
      }
      for (const tab of scopedTabs) {
        const ptyIds = current.ptyIdsByTabId[tab.id]
        if (ptyIds?.some((id) => slept.has(id))) {
          draft.set(
            tab.id,
            ptyIds.filter((id) => !slept.has(id))
          )
        }
      }
    }
    const next = draft.finish()
    return next === current.ptyIdsByTabId ? current : { ptyIdsByTabId: next }
  })
}
