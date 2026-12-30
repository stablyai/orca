import React, { useState } from 'react'
import { Ban, Check, ChevronDown, ChevronRight, CircleDashed, CircleDot, Copy } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import {
  getClosedIssueReason,
  type GitHubWorkItem
} from '../../../../../shared/github/work-items/work-item-types'
import type { TaskPageGitHubCloseAction } from '@/components/task-page/github/issue-status/task-page-github-status-actions'
import { getStateLabel } from '@/components/github/work-item-state-presentation'
import { useTranslate } from '@/i18n/use-translate'
import { TaskPageGitHubDuplicatePicker } from '@/components/task-page/github/issue-status/DuplicatePicker'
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
  const closeReason = getClosedIssueReason({ ...item, state: localState })
  const [open, setOpen] = useState(false)
  const [duplicatePickerOpen, setDuplicatePickerOpen] = useState(false)
  const handleOpenChange = (nextOpen: boolean): void => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setDuplicatePickerOpen(false)
    }
  }
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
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
      </PopoverTrigger>
      <PopoverContent
        className={cn(duplicatePickerOpen ? 'w-[360px]' : 'w-56', 'p-1')}
        align="start"
      >
        {duplicatePickerOpen ? (
          <TaskPageGitHubDuplicatePicker
            item={item}
            title={duplicatePickerTitle}
            ClosedIssueIcon={CircleDashed}
            onPick={(duplicateOf) => {
              onStateChange('closed', { stateReason: 'duplicate', duplicateOf })
              handleOpenChange(false)
            }}
            onBack={() => setDuplicatePickerOpen(false)}
          />
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                onStateChange('open')
                handleOpenChange(false)
              }}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-[12px] hover:bg-accent',
                localState === 'open' && 'bg-accent/50'
              )}
            >
              <CircleDot className="size-4 text-muted-foreground" />
              {t('auto.components.GitHubItemDialog.dc1ca081a8', 'Open')}
            </button>
            <button
              type="button"
              onClick={() => {
                onStateChange('closed', { stateReason: 'completed' })
                handleOpenChange(false)
              }}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent',
                closeReason === 'completed' && 'bg-accent/50'
              )}
            >
              <Check className="size-4 text-muted-foreground" />
              {t('auto.components.TaskPage.closeAsCompleted', 'Close as completed')}
            </button>
            <button
              type="button"
              onClick={() => {
                onStateChange('closed', { stateReason: 'not_planned' })
                handleOpenChange(false)
              }}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent',
                closeReason === 'not_planned' && 'bg-accent/50'
              )}
            >
              <Ban className="size-4 text-muted-foreground" />
              {t('auto.components.TaskPage.closeAsNotPlanned', 'Close as not planned')}
            </button>
            <button
              type="button"
              onClick={() => setDuplicatePickerOpen(true)}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent',
                closeReason === 'duplicate' && 'bg-accent/50'
              )}
            >
              <Copy className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">
                {t('auto.components.TaskPage.closeAsDuplicate', 'Close as duplicate')}
              </span>
              <ChevronRight className="size-3.5 text-muted-foreground" />
            </button>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
