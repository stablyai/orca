import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import * as sharedWs from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import { resolveTerminalNotificationOwner } from '../../../attention/notification-subject-owner'
import { notificationExecutionHostForOwner } from '../../../../../shared/notifications/notification-source'
import type { AgentCompletionStatusSnapshot } from '../agent-completion/agent-completion-coordinator-types'
import { isCurrentKnownPaneKey } from './terminal-notification-liveness'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '../../../store/index'
import type { TerminalNotificationEvent } from './dispatch-terminal-notification'
import { createTerminalAttentionSurface } from './terminal-attention-surface'

const AGENTS = new Set(['claude', 'codex', 'antigravity'])
const SUPPRESSED = { delivered: false, reason: 'suppressed-switch' } as const
export type LimitDeliver = {
  status: 'deliver'
  failure?: AgentSessionFailureFact
  reasonText?: string
  mobileDeliveredByHost?: true
}
type Hook = NonNullable<AgentCompletionStatusSnapshot['limitHook']>
const pending = new Map<string, Set<AbortController>>()

export function cancelTerminalLimitQueries(paneKey: string): void {
  pending.get(paneKey)?.forEach((ac) => ac.abort())
  pending.delete(paneKey)
}

export function captureTerminalLimitHook(
  worktreeId: string,
  paneKey: string,
  ptyId: string | null,
  snapshot: AgentCompletionStatusSnapshot
): Hook | undefined {
  return snapshot.state === 'done' &&
    snapshot.mainAgent?.state === 'done' &&
    snapshot.mainAgent.outcome === 'failure' &&
    AGENTS.has(snapshot.agentType ?? '') &&
    (snapshot.stateStartedAt !== undefined || snapshot.turnEndedAt !== undefined)
    ? { worktreeId, paneKey, ptyId, snapshot }
    : undefined
}

export function queryTerminalLimit(
  event: TerminalNotificationEvent,
  dispatch: (
    worktreeId: string,
    event: TerminalNotificationEvent,
    verdict?: LimitDeliver
  ) => boolean
): boolean {
  const hook = event.agentStatusSnapshot?.limitHook
  if (
    !hook ||
    event.source !== 'agent-task-complete' ||
    event.agentCompletionSource === 'title' ||
    event.agentCompletionSource === 'process-exit'
  ) {
    return false
  }
  const {
    paneKey,
    worktreeId,
    ptyId,
    snapshot: { stateStartedAt: sAt, turnEndedAt: eAt }
  } = hook
  const original = { ...event, paneKey, ptyId, agentStatusSnapshot: hook.snapshot }
  const owner = resolveTerminalNotificationOwner(useAppStore.getState(), worktreeId, original)
  const host = notificationExecutionHostForOwner(owner)
  const environmentId = owner?.runtimeEnvironmentId
  if (sharedWs.shareIdOfSharedHostId(host) || (host && !environmentId)) {
    return false
  }
  const ac = new AbortController()
  const waits = pending.get(paneKey) ?? new Set<AbortController>()
  waits.add(ac)
  pending.set(paneKey, waits)
  const superseded = () => {
    const c = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
    return Boolean(
      c?.state === 'working' ||
      (c?.turnStartedAt ?? 0) > (sAt ?? eAt ?? 0) ||
      (event.ownerWindowClosed
        ? !c
        : !isCurrentKnownPaneKey(useAppStore.getState(), worktreeId, paneKey))
    )
  }
  const unsub = useAppStore
    .getState()
    .agentStatusByPaneKey.subscribe(paneKey, () => superseded() && ac.abort())
  if (superseded()) {
    ac.abort()
  }
  const finish = (verdict?: LimitDeliver) => {
    const s = useAppStore.getState()
    if (
      ac.signal.aborted ||
      superseded() ||
      (verdict &&
        notificationExecutionHostForOwner(
          resolveTerminalNotificationOwner(s, worktreeId, original)
        ) !== host)
    ) {
      return event.onDispatchResult?.(SUPPRESSED)
    }
    const viewed =
      (verdict !== undefined || Boolean(environmentId)) &&
      event.ownerWindowClosed !== true &&
      createTerminalAttentionSurface(s).isSurfaceViewed({
        workspaceId: worktreeId,
        surfaceKey: paneKey
      })
    const ackAt = s.acknowledgedAgentsByPaneKey?.[paneKey]
    if (viewed || (ackAt !== undefined && ackAt >= (sAt ?? eAt ?? 0))) {
      return event.onDispatchResult?.({ delivered: false, reason: 'already-read' })
    }
    if (!dispatch(worktreeId, verdict ? original : event, verdict)) {
      event.onDispatchResult?.(null)
    }
  }
  void callRuntimeRpc<{ status: 'unmatched' | 'suppressed' } | LimitDeliver>(
    environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
    'terminal.limitSwitchStatus',
    {
      worktreeId: environmentId ? sharedWs.unscopeSharedFolderWorkspaceKey(worktreeId) : worktreeId,
      paneKey: environmentId ? toHostSessionPaneKey(paneKey) : paneKey,
      ptyId:
        environmentId && ptyId
          ? (parseRemoteRuntimePtyId(ptyId)?.handle ?? ptyId)
          : (ptyId ?? undefined),
      stateStartedAt: sAt,
      turnEndedAt: eAt
    },
    { timeoutMs: 92_000, responseTimeoutMs: 92_000, signal: ac.signal, background: true }
  )
    .then(
      (res) =>
        ac.signal.aborted || res.status === 'suppressed'
          ? event.onDispatchResult?.(SUPPRESSED)
          : finish(res.status === 'deliver' ? res : undefined),
      () => (ac.signal.aborted ? event.onDispatchResult?.(SUPPRESSED) : finish())
    )
    .finally(() => {
      unsub()
      waits.delete(ac)
      if (!waits.size && pending.get(paneKey) === waits) {
        pending.delete(paneKey)
      }
    })
  return true
}
