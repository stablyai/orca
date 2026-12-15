import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import type * as notif from '../../../../../shared/notifications/notification-settings-types'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import * as sharedWs from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import * as attention from '../../../attention/agent-attention-policy'
import { isWorktreeNotificationDeliveryMuted } from '@/attention/worktree-notification-mute'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '../../../store/index'
import type { TerminalNotificationEvent } from './dispatch-terminal-notification'
import { createTerminalAttentionSurface } from './terminal-attention-surface'

const AGENTS = new Set(['claude', 'codex', 'antigravity'])
const SUPPRESSED = { delivered: false, reason: 'suppressed-switch' } as const
export type PairedLimitDeliver = {
  status: 'deliver'
  failure?: AgentSessionFailureFact
  reasonText?: string
  mobileDeliveredByHost?: true
}
export function queryPairedTerminalLimit(
  environmentId: string | null | undefined,
  event: TerminalNotificationEvent,
  req: Partial<notif.NotificationDispatchRequest>,
  decision: ReturnType<typeof attention.resolveAgentAttention>,
  deliver: (req: attention.AgentAttentionDeliveryRequest, paired: PairedLimitDeliver | null) => void
): boolean {
  const { paneKey, worktreeId = '', agentStateStartedAt: sAt, agentTurnEndedAt: eAt } = req
  if (
    !environmentId ||
    !paneKey ||
    sharedWs.shareIdOfSharedHostId(req.executionHost) ||
    event.source !== 'agent-task-complete' ||
    event.agentCompletionSource === 'title' ||
    event.agentCompletionSource === 'process-exit' ||
    req.agentState !== 'done' ||
    req.agentTurnOutcome !== 'failure' ||
    !AGENTS.has(req.agentType ?? '') ||
    (sAt === undefined && eAt === undefined)
  ) {
    return false
  }
  const ac = new AbortController()
  const superseded = () => {
    const c = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
    return Boolean(c?.state === 'working' || (sAt !== undefined && (c?.turnStartedAt ?? 0) > sAt))
  }
  const unsub = useAppStore
    .getState()
    .agentStatusByPaneKey.subscribe(paneKey, () => superseded() && ac.abort())
  const release = (paired: PairedLimitDeliver | null) => {
    const s = useAppStore.getState()
    if (superseded()) {
      return event.onDispatchResult?.(SUPPRESSED)
    }
    const viewed =
      event.ownerWindowClosed !== true &&
      createTerminalAttentionSurface(s).isSurfaceViewed({
        workspaceId: worktreeId,
        surfaceKey: paneKey
      })
    const ackAt = s.acknowledgedAgentsByPaneKey?.[paneKey]
    if (viewed || (ackAt !== undefined && ackAt >= (sAt ?? eAt ?? 0))) {
      return event.onDispatchResult?.({ delivered: false, reason: 'already-read' })
    }
    attention.applyAgentAttention(decision, {
      unread: s.markAgentAttentionUnread,
      requestDelivery: isWorktreeNotificationDeliveryMuted(s, worktreeId)
        ? () => event.onDispatchResult?.({ delivered: false, reason: 'host-muted' })
        : (r) => deliver({ ...r, workspaceIsActive: s.activeWorktreeId === worktreeId }, paired)
    })
  }
  void callRuntimeRpc<{ status: 'unmatched' | 'suppressed' } | PairedLimitDeliver>(
    { kind: 'environment', environmentId },
    'terminal.limitSwitchStatus',
    {
      worktreeId: sharedWs.unscopeSharedFolderWorkspaceKey(worktreeId),
      paneKey: toHostSessionPaneKey(paneKey),
      ptyId: req.agentPtyId
        ? (parseRemoteRuntimePtyId(req.agentPtyId)?.handle ?? req.agentPtyId)
        : undefined,
      stateStartedAt: sAt,
      turnEndedAt: eAt
    },
    { timeoutMs: 92_000, responseTimeoutMs: 92_000, signal: ac.signal, background: true }
  )
    .then(
      (res) =>
        ac.signal.aborted || res.status === 'suppressed'
          ? event.onDispatchResult?.(SUPPRESSED)
          : release(res.status === 'deliver' ? res : null),
      () => (ac.signal.aborted ? event.onDispatchResult?.(SUPPRESSED) : release(null))
    )
    .finally(unsub)
  return true
}
