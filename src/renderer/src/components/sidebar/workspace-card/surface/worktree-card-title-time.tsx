import React from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import type { SlotException } from '../slots/worktree-card-slot-signal'
import { WorktreeCardTitleTime } from '../slots/WorktreeCardSlot'

export const OFFLINE_SLOT_SIGNAL = { kind: 'offline' } as const

/** Subscribes to the 30s clock only when a card has a timestamp to format. */
export function LiveTitleTime({
  exceptions,
  at
}: {
  exceptions: readonly SlotException[]
  at: number | null
}): React.JSX.Element {
  const now = useNow(30_000, at !== null)
  return <WorktreeCardTitleTime exceptions={exceptions} at={at} now={now} />
}
