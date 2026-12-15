import type { AgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult
} from '../../../../../shared/notifications/notification-settings-types'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toHostSessionPaneKey } from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  shareIdOfSharedHostId,
  unscopeSharedFolderWorkspaceKey
} from '../../../../../shared/workspace/identity/shared-folder-workspace-id'
import * as attention from '../../../attention/agent-attention-policy'
import { isWorktreeNotificationDeliveryMuted } from '@/attention/worktree-notification-mute'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { useAppStore } from '../../../store/index'
import type { TerminalNotificationEvent } from './dispatch-terminal-notification'

const AGENTS = new Set(['claude', 'codex', 'antigravity'])
const SUPPRESSED: NotificationDispatchResult = { delivered: false, reason: 'suppressed-switch' }

export type PairedLimitDeliver = {
  status: 'deliver'
  failure?: AgentSessionFailureFact
  reasonText?: string
  mobileDeliveredByHost?: true
}

export function queryPairedTerminalLimit(
  environmentId: string | null | undefined,
  event: TerminalNotificationEvent,
  req: Partial<NotificationDispatchRequest>,
  decision: ReturnType<typeof attention.resolveAgentAttention>,
  deliver: (req: attention.AgentAttentionDeliveryRequest, paired: PairedLimitDeliver | null) => void
): boolean {
  const {
    paneKey,
    worktreeId = '',
    agentStateStartedAt: startedAt,
    agentTurnEndedAt: endedAt,
    agentPtyId: ptyId
  } = req
  if (
    !environmentId ||
    shareIdOfSharedHostId(req.executionHost) ||
    !paneKey ||
    event.source !== 'agent-task-complete' ||
    event.agentCompletionSource === 'title' ||
    event.agentCompletionSource === 'process-exit' ||
    req.agentState !== 'done' ||
    req.agentTurnOutcome !== 'failure' ||
    !req.agentType ||
    !AGENTS.has(req.agentType) ||
    (startedAt === undefined && endedAt === undefined)
  ) {
    return false
  }
  const ac = new AbortController()
  const superseded = () => {
    const c = useAppStore.getState().agentStatusByPaneKey.get(paneKey)
    return Boolean(
      c?.state === 'working' || (startedAt !== undefined && (c?.turnStartedAt ?? 0) > startedAt)
    )
  }
  const unsub = useAppStore
    .getState()
    .agentStatusByPaneKey.subscribe(paneKey, () => superseded() && ac.abort())
  const waitMs =
    Math.min(
      90_000,
      Math.max(1_000, 90_000 - Math.max(0, Date.now() - (startedAt ?? endedAt ?? Date.now())))
    ) + 2_000
  const release = (paired: PairedLimitDeliver | null) => {
    const s = useAppStore.getState()
    if (superseded()) {
      return event.onDispatchResult?.(SUPPRESSED)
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
      worktreeId: unscopeSharedFolderWorkspaceKey(worktreeId),
      paneKey: toHostSessionPaneKey(paneKey),
      ptyId: ptyId ? (parseRemoteRuntimePtyId(ptyId)?.handle ?? ptyId) : undefined,
      stateStartedAt: startedAt,
      turnEndedAt: endedAt
    },
    { timeoutMs: waitMs, responseTimeoutMs: waitMs, signal: ac.signal, background: true }
  )
    .then(
      (res) =>
        ac.signal.aborted || res.status === 'suppressed'
          ? event.onDispatchResult?.(SUPPRESSED)
          : release(res.status === 'deliver' ? res : null),
      (err) =>
        !ac.signal.aborted && err instanceof RuntimeRpcCallError && err.code === 'method_not_found'
          ? release(null)
          : event.onDispatchResult?.(ac.signal.aborted ? SUPPRESSED : null)
    )
    .finally(unsub)
  return true
}
