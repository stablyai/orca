import React from 'react'
import { Check, ChevronDown, CircleDashed, CircleDot } from 'lucide-react'
import { cn } from '@/lib/class-names'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskPageGitHubCloseAction } from '@/components/task-page/github/issue-status/task-page-github-status-actions'
import { getStateLabel } from '@/components/github/work-item-state-presentation'
import { useTranslate } from '@/i18n/use-translate'
import { GitHubIssueStateMenu } from '@/components/task-page/github/issue-status/IssueStateMenu'
import { getStateTone } from '../load-item-details/work-item-state-badge'

export function GHEditSectionStatusPopover({
  item,
  variant,
  localState,
  isPending,
  duplicatePickerTitle,
  onStateChange
}: {
  item: GitHubWorkItem
  variant: 'sidebar' | 'pill'
  localState: GitHubWorkItem['state']
  isPending: boolean
  duplicatePickerTitle: string
  onStateChange: (newState: 'open' | 'closed', closeAction?: TaskPageGitHubCloseAction) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isSidebar = variant === 'sidebar'
  return (
    <GitHubIssueStateMenu
      item={item}
      localState={localState}
      openLabel={t('auto.components.GitHubItemDialog.dc1ca081a8', 'Open')}
      CompletedIcon={Check}
      ClosedIssueIcon={CircleDashed}
      duplicatePickerTitle={duplicatePickerTitle}
      onStateChange={onStateChange}
      trigger={
        <button
          type="button"
          disabled={isPending}
          className={cn(
            isSidebar
              ? 'inline-flex w-full items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[12px] font-medium transition hover:brightness-125 hover:ring-1 hover:ring-white/10 disabled:opacity-50'
              : 'group/status inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-[11px] font-medium transition hover:brightness-125 hover:ring-1 hover:ring-white/10 disabled:opacity-50',
            localState === 'closed'
              ? getStateTone({ ...item, state: localState })
              : 'border-border/60 bg-muted/20 text-foreground hover:bg-accent/60'
          )}
        >
          <span className="inline-flex items-center gap-1.5">
            {localState === 'closed' ? (
              <CircleDashed className={isSidebar ? 'size-3.5' : 'size-3'} />
            ) : (
              <CircleDot className={cn(isSidebar ? 'size-3.5' : 'size-3', 'text-emerald-500')} />
            )}
            {getStateLabel({ ...item, state: localState }, t)}
          </span>
          <ChevronDown className={isSidebar ? 'size-3 opacity-60' : 'size-2.5 opacity-50'} />
        </button>
      }
    />
  )
}
