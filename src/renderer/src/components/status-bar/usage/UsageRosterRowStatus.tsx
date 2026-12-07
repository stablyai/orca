import React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageRosterRowState } from './usage-roster-row-state'
import { UsageNoteInfo } from './UsageNoteInfo'

/** A roster row's status when it has no usage to show: the message, its note, and sign-in. */
export function UsageRosterRowStatus({
  p,
  state,
  noteId,
  showSignInAction,
  pulseClass,
  className
}: {
  p: ProviderRateLimits
  state: UsageRosterRowState
  noteId?: string
  showSignInAction: boolean
  pulseClass?: string
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      data-usage-status=""
      // Why basis auto and shrink-[8]: the status yields well before the name, but they share the cut.
      className={cn('flex min-w-0 flex-auto shrink-[8] items-center gap-2.5', className)}
    >
      {/* Why wrap: the chip shows only an alert, so this row is where the message is read. */}
      <span
        className={cn(
          'min-w-0 shrink-[8] text-[11px] break-words text-muted-foreground',
          pulseClass
        )}
      >
        {state.statusLabel}
      </span>
      {state.note ? (
        <>
          <UsageNoteInfo note={state.note} />
          <span id={noteId} hidden>
            {state.note}
          </span>
        </>
      ) : null}
      {p.provider === 'antigravity' ? (
        <span
          data-usage-placeholder=""
          className={cn(
            'ml-auto w-9 shrink-0 text-right text-[12px] font-medium tabular-nums text-muted-foreground',
            pulseClass
          )}
        >
          --
        </span>
      ) : null}
      {showSignInAction ? (
        <span
          className={cn(
            'shrink-0 rounded-md border border-border bg-secondary px-2.5 py-0.5 text-xs text-foreground',
            p.provider !== 'antigravity' && 'ml-auto'
          )}
        >
          {t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}
        </span>
      ) : null}
    </span>
  )
}
