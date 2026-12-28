import type { UserAttention } from '#shared/program-status/user-attention'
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
    useAppStore.getState().withdrawUserAttentionUnread(paneKey)
  }
}
