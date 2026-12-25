import React from 'react'
import { Pencil } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'

/** Compact indicator shown on desktop sidebar session rows that have an unsent composer draft. */
export const SessionDraftIndicator = React.memo(
  function SessionDraftIndicator(): React.JSX.Element {
    const t = useTranslate()
    const label = t('sidebar.agentRow.draft', 'Draft')
    return (
      <span
        className="inline-flex shrink-0 items-center gap-0.5 text-3xs font-medium leading-none text-worktree-sidebar-foreground/80"
        data-session-draft-indicator=""
        title={label}
      >
        <Pencil className="size-2.5 shrink-0" aria-hidden="true" />
        <span className="sr-only @min-[13rem]:not-sr-only">{label}</span>
      </span>
    )
  }
)
