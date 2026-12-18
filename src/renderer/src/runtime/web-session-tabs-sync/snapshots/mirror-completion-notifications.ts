import { recordAgentFinishDropped } from '@/attention/agent-finish-drop-breadcrumb'
import { observeAgentHookCompletionForNotification } from '@/components/terminal-pane/agent-completion/hook-lane/agent-hook-completion-notifications'
import { isSeenHostReplay } from '@/hooks/ipc-events/agent-status/agent-status-routing'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { HostSessionMirrorPatchVerdict } from '../hydration/mirror-settle'
import { prepareSessionMirrorAttention } from '../subscriptions/session-mirror-attention-wake'
import {
  rememberSilentAttention,
  retainedSilentAttention
} from '../subscriptions/silent-mirror-attention'
import {
  isWakeAttentionEdge,
  mirrorNotificationPayload,
  type MirrorCompletionNotification
} from './wake-attention-edge'

type MirrorStatus = {
  snapshot: RuntimeMobileSessionTabsResult
  hostRow: AgentStatusEntry
  row: AgentStatusEntry
  priorRow: AgentStatusEntry | undefined
  turnCompletedAt: number | undefined
  clientOwnedNotification: boolean
  localStateStartedAt: number | undefined
}

export function createMirrorCompletionNotifications(
  verdict: HostSessionMirrorPatchVerdict,
  mode: MirrorCompletionNotification
) {
  const attention = prepareSessionMirrorAttention(verdict, mode)
  const silent: Parameters<typeof rememberSilentAttention>[] = []
  const statuses: (MirrorStatus & { knownPane: boolean; transition: boolean })[] = []

  function collect(status: MirrorStatus): void {
    const { snapshot, hostRow, row, priorRow, clientOwnedNotification } = status
    const frame = attention.bySource.get(snapshot)
    const retained = retainedSilentAttention(frame, hostRow.paneKey, priorRow, row)
    if (frame && retained && !clientOwnedNotification) {
      silent.push([frame, hostRow.paneKey, row, retained.bootstrap, retained])
      return
    }
    const knownPane =
      priorRow !== undefined &&
      priorRow.worktreeId === row.worktreeId &&
      priorRow.connectionId === row.connectionId &&
      !priorRow.restoredUnconfirmed
    const transition = !row.restoredUnconfirmed && isWakeAttentionEdge(priorRow, row)
    if (frame && (transition || row.state === 'done' || status.turnCompletedAt !== undefined)) {
      attention.record(frame, hostRow, knownPane, transition, status.turnCompletedAt)
    }
    statuses.push({ ...status, knownPane, transition })
  }

  function commit(): void {
    for (const evidence of silent) {
      rememberSilentAttention(...evidence)
    }
    // Match only transitions accepted by the store, once the entire frame is known.
    const matches = attention.commit()
    for (const {
      snapshot,
      hostRow,
      row,
      priorRow,
      turnCompletedAt,
      clientOwnedNotification,
      localStateStartedAt,
      knownPane,
      transition
    } of statuses) {
      const frame = attention.bySource.get(snapshot)
      const match = matches.get(hostRow)
      const backgroundUpdate = mode === 'background-update' && knownPane
      const wakeEdge = match === 'exact' || match === 'implicit'
      const notifyCompletion =
        match !== 'stale' &&
        ((mode === true && (knownPane || clientOwnedNotification)) ||
          backgroundUpdate ||
          wakeEdge ||
          (mode !== 'replay' &&
            knownPane &&
            !clientOwnedNotification &&
            !isSeenHostReplay(
              {
                isReplay: true,
                stateStartedAt: row.stateStartedAt,
                turnCompletedAt,
                turnEndedAt: row.turnEndedAt
              },
              row.state,
              priorRow
            )))
      const worktreeId = row.worktreeId ?? snapshot.worktree
      if (!notifyCompletion && row.state !== 'working') {
        if (frame && transition && !clientOwnedNotification) {
          rememberSilentAttention(frame, hostRow.paneKey, row, mode === 'bootstrap')
        }
        if (row.state === 'done') {
          recordAgentFinishDropped('host-replay-skipped', {
            workspaceId: worktreeId,
            paneKey: row.paneKey
          })
        }
        continue
      }
      observeAgentHookCompletionForNotification({
        paneKey: row.paneKey,
        worktreeId,
        ...(!notifyCompletion ? { seedOnly: true } : {}),
        ...(wakeEdge ? { hostAttestedEdge: true } : {}),
        ...(frame && transition && match !== 'exact' && !clientOwnedNotification
          ? {
              onUnannouncedAttention: () =>
                rememberSilentAttention(frame, hostRow.paneKey, row, false)
            }
          : {}),
        payload: {
          ...mirrorNotificationPayload(row, turnCompletedAt),
          ...(clientOwnedNotification ? { localStateStartedAt } : {})
        }
      })
    }
  }

  return { collect, commit }
}
