import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { UserAttention } from '#shared/program-status/user-attention'
import { dispatchTerminalNotification } from '@/components/terminal-pane/notifications/dispatch-terminal-notification'
import { useAppStore } from '@/store/index'
import { readQuietTurnEnd } from './write-attention-unread'

/** A pane's user-level mark changed: a new one alerts like an agent's own prompt, a cleared one takes its unread back. */
export function announceUserAttentionChange({
  worktreeId,
  paneKey,
  previous,
  current,
  ownerWindowClosed
}: {
  worktreeId: string
  paneKey: string
  previous: UserAttention | undefined
  current: UserAttention | undefined
  ownerWindowClosed?: true
}): void {
  const state = useAppStore.getState()
  if (current && current.at !== previous?.at) {
    // One burst can bring an ask and take it back before this runs.
    if (state.agentStatusByPaneKey.get(paneKey)?.userAttention?.at !== current.at) {
      return
    }
    dispatchTerminalNotification(worktreeId, {
      source: 'user-attention',
      paneKey,
      userAttention: current,
      ownerWindowClosed
    })
  } else if (previous && !current) {
    state.withdrawUserAttentionUnread(paneKey)
    // The ask kept its finished turn unread too.
    if (state.agentStatusByPaneKey.get(paneKey)?.state === 'done') {
      readQuietTurnEnd(state, paneKey)
    }
  }
}

/** The same for an event from this window's host; a window that only observes leaves it to the owner. */
export function announceHostUserAttention(
  data: Pick<AgentStatusIpcPayload, 'worktreeId' | 'observeOnly' | 'ownerWindowClosed'>,
  paneKey: string,
  owningWorktreeId: string | undefined,
  previous: { userAttention?: UserAttention } | undefined,
  current: { userAttention: UserAttention | null }
): void {
  const worktreeId = data.worktreeId ?? owningWorktreeId
  if (worktreeId && data.observeOnly !== true) {
    announceUserAttentionChange({
      worktreeId,
      paneKey,
      previous: previous?.userAttention,
      current: current.userAttention ?? undefined,
      ownerWindowClosed: data.ownerWindowClosed
    })
  }
}
