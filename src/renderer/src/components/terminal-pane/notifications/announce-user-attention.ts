import type { UserAttention } from '#shared/program-status/user-attention'
import { readQuietTurnEnd } from '@/attention/write-attention-unread'
import { useAppStore } from '@/store/index'
import { dispatchTerminalNotification } from './dispatch-terminal-notification'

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
  if (current && current.at !== previous?.at) {
    dispatchTerminalNotification(worktreeId, {
      source: 'user-attention',
      paneKey,
      userAttention: current,
      ownerWindowClosed
    })
  } else if (previous && !current) {
    const state = useAppStore.getState()
    state.withdrawUserAttentionUnread(paneKey)
    // The ask kept its finished turn unread too; what the person marked unread stays.
    if (
      state.agentStatusByPaneKey.get(paneKey)?.state === 'done' &&
      state.manuallyUnreadTurnsByPaneKey[paneKey] === undefined
    ) {
      readQuietTurnEnd(state, paneKey)
    }
  }
}
