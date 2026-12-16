import React, { useState } from 'react'
import { ChevronDown, Copy, LoaderCircle, RefreshCw, Sparkles, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ActionTooltip, type PullRequestPrimaryAiAction } from './HostedReviewStateActions'

export type PullRequestConflictActions = {
  /** Present only when AI actions are on for this workspace. */
  resolveWithAi: PullRequestPrimaryAiAction | null
  syncing: boolean
  canSync: boolean
  onSyncBranch: () => void
  onCopyCommands: () => void
  onOpenSourceControl: () => void
}

const SPIN = 'animate-spin motion-reduce:animate-none'
const ITEM =
  'flex h-7 w-full cursor-pointer items-center rounded-md px-2 text-left text-xs text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

/**
 * The header's one action while conflicts block the merge: GitHub's merge-box label, opening the
 * ways to resolve them. The page lists no files; resolving happens in the agent or Source Control.
 */
export function ResolveConflictsAction({
  actions
}: {
  actions: PullRequestConflictActions
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const ai = actions.resolveWithAi
  const run = (fn: () => void) => () => {
    setOpen(false)
    fn()
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="default" size="toolbar">
          {t('pullRequestSidebar.resolveConflicts', 'Resolve conflicts')}
          <ChevronDown className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={4}>
        <div className="w-[264px] p-2">
          <div className="flex items-start gap-1.5 px-1 pt-1">
            <TriangleAlert className="mt-px size-3.5 shrink-0 text-status-warning" />
            <span className="text-xs font-medium text-foreground">
              {t(
                'pullRequestSidebar.conflictsTitle',
                'This branch has conflicts that must be resolved'
              )}
            </span>
          </div>
          <div className="mt-2 ml-6 flex flex-wrap gap-1.5">
            {ai && (
              <TooltipProvider>
                <ActionTooltip disabled={ai.disabled} text={ai.disabledReason}>
                  <Button
                    type="button"
                    variant="default"
                    size="xs"
                    disabled={ai.disabled}
                    onClick={run(ai.onClick)}
                  >
                    {ai.busy ? (
                      <LoaderCircle className={cn('size-3', SPIN)} />
                    ) : (
                      <Sparkles className="size-3" />
                    )}
                    {ai.label}
                  </Button>
                </ActionTooltip>
              </TooltipProvider>
            )}
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={actions.syncing || !actions.canSync}
              onClick={run(actions.onSyncBranch)}
            >
              <RefreshCw className={cn('size-3', actions.syncing && SPIN)} />
              {t('auto.components.right.sidebar.ChecksPanel.sync.branch', 'Sync Branch')}
            </Button>
            <Button type="button" variant="outline" size="xs" onClick={run(actions.onCopyCommands)}>
              <Copy className="size-3" />
              {t('auto.components.right.sidebar.checks.panel.content.084c516efb', 'Copy Commands')}
            </Button>
          </div>
          <div className="my-2 h-px bg-border" />
          <button type="button" className={ITEM} onClick={run(actions.onOpenSourceControl)}>
            <span className="ml-4">
              {t('pullRequestSidebar.openInSourceControl', 'Open in Source Control')}
            </span>
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
