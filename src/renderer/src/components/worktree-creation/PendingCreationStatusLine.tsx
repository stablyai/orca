import React from 'react'
import { Loader2 } from 'lucide-react'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  getVisibleCheckoutProgress,
  type PendingWorktreeCreation
} from '@/lib/workspace/creation/pending-worktree-creation'
import { getCreationProgressLabel } from '@/lib/workspace/creation/creation-progress-detail-label'
import { formatElapsedTime, useWorktreeCreationClock } from './worktree-creation-clock'

/** The workspace loader line a pending chat shows before its first message; the clock stays here so the composer does not rerender every second. */
export function PendingCreationStatusLine({
  entry
}: {
  entry: PendingWorktreeCreation
}): React.JSX.Element {
  const t = useTranslate()
  const progressLabelId = React.useId()
  const now = useWorktreeCreationClock(entry.status === 'creating')
  const handedOff = entry.chatInputHandedOff === true
  // Once the worktree is ready the chat is opening; the creation steps no longer describe the wait.
  const label = handedOff
    ? t('auto.components.worktree.creation.PendingNativeChatCreation.openingChat', 'Opening chat…')
    : getCreationProgressLabel(entry, t)
  const checkoutProgress = handedOff ? null : getVisibleCheckoutProgress(entry)
  return (
    <div className="flex w-full max-w-xs flex-col items-center gap-2 text-xs text-chat-foreground-faint">
      <div className="flex items-center gap-2">
        <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" />
        {/* Only the phase is live; the ticking elapsed time stays out of the announcement. */}
        <span id={progressLabelId} role="status" className="tabular-nums">
          {label}
        </span>
        <span className="whitespace-nowrap tabular-nums opacity-70">
          {formatElapsedTime(now - (entry.chatHandedOffAt ?? entry.startedAt), t)}
        </span>
      </div>
      <div
        aria-hidden={!checkoutProgress}
        className={cn(
          'h-1 w-full transition-opacity motion-reduce:transition-none',
          checkoutProgress ? 'opacity-100' : 'opacity-0'
        )}
      >
        <Progress
          value={checkoutProgress?.percent ?? 0}
          aria-labelledby={checkoutProgress ? progressLabelId : undefined}
          className="h-1 w-full"
        />
      </div>
    </div>
  )
}
