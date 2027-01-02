import React, { useState } from 'react'
import { Ban, ChevronRight, CircleDot, Copy, type LucideIcon } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  getClosedIssueReason,
  type GitHubWorkItem
} from '#shared/github/work-items/work-item-types'
import { TaskPageGitHubDuplicatePicker } from './DuplicatePicker'
import type { TaskPageGitHubCloseAction } from './task-page-github-status-actions'

/** Opens from `trigger` and offers Open, the close reasons and the issue a duplicate points to. */
export function GitHubIssueStateMenu({
  item,
  localState,
  trigger,
  openLabel,
  CompletedIcon,
  ClosedIssueIcon,
  duplicatePickerTitle,
  insideClickableRow = false,
  onStateChange
}: {
  item: GitHubWorkItem
  localState: GitHubWorkItem['state']
  trigger: React.ReactElement
  /** Portuguese uses another word for an open issue in the list than in the dialog. */
  openLabel: string
  CompletedIcon: LucideIcon
  ClosedIssueIcon: LucideIcon
  duplicatePickerTitle: string
  insideClickableRow?: boolean
  onStateChange: (newState: 'open' | 'closed', closeAction?: TaskPageGitHubCloseAction) => void
}): React.JSX.Element {
  const t = useTranslate()
  const closeReason = getClosedIssueReason({ ...item, state: localState })
  const [open, setOpen] = useState(false)
  const [duplicatePickerOpen, setDuplicatePickerOpen] = useState(false)
  const handleOpenChange = (nextOpen: boolean): void => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setDuplicatePickerOpen(false)
    }
  }
  const keepInside = insideClickableRow
    ? (event: React.SyntheticEvent): void => event.stopPropagation()
    : undefined
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        className={cn(duplicatePickerOpen ? 'w-[360px]' : 'w-56', 'p-1')}
        align="start"
        onClick={keepInside}
        onKeyDown={keepInside}
      >
        {duplicatePickerOpen ? (
          <TaskPageGitHubDuplicatePicker
            item={item}
            title={duplicatePickerTitle}
            ClosedIssueIcon={ClosedIssueIcon}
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
              {openLabel}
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
              <CompletedIcon className="size-4 text-muted-foreground" />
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
