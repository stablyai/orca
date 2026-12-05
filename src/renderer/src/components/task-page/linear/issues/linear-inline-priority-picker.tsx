import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Check, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { writeLinearIssue } from '@/lib/work-items/linear/linear-issue-write'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { useAppStore } from '@/store/index'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { getLinearPriorityLabel } from '@/components/task-page/task-page-localized-options'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { LinearPriorityIcon } from './linear-priority-icon'

const PRIORITY_OPTIONS = [1, 2, 3, 4, 0] as const

export function LinearInlinePriorityPicker({
  issue,
  sourceContext,
  className
}: {
  issue: LinearIssue
  sourceContext?: TaskSourceContext | null
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const providerSettings = sourceContext ?? defaultScopeSource(settings)
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const reqRef = useRef(0)

  useEffect(
    () => () => {
      reqRef.current += 1
    },
    []
  )

  const handleSelect = useCallback(
    (priority: number) => {
      setOpen(false)
      if (pending || priority === issue.priority) {
        return
      }
      reqRef.current += 1
      const reqId = reqRef.current
      const scope = getLinearSourceScope(providerSettings)
      setPending(true)
      void writeLinearIssue(issue, { priority }, providerSettings, () =>
        linearUpdateIssue(providerSettings, issue.id, { priority }, issue.workspaceId)
      )
        .then((result) => {
          if (reqId !== reqRef.current) {
            return
          }
          if (result.ok === false) {
            toast.error(
              taskProviderErrorMessage(result) ||
                translate(
                  'auto.components.TaskPage.linearPriorityUpdateFailed',
                  'Failed to update priority'
                )
            )
            return
          }
          useAppStore.getState().invalidateLinearIssueLists({ scope })
          useAppStore.getState().recordFeatureInteraction('linear-tasks')
        })
        .catch(() => {
          if (reqId === reqRef.current) {
            toast.error(
              translate(
                'auto.components.TaskPage.linearPriorityUpdateFailed',
                'Failed to update priority'
              )
            )
          }
        })
        .finally(() => {
          if (reqId === reqRef.current) {
            setPending(false)
          }
        })
    },
    [issue, pending, providerSettings]
  )

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={pending}
              onClick={(e) => e.stopPropagation()}
              aria-label={t(
                'auto.components.TaskPage.linearChangePriority',
                'Change priority from {{value0}}',
                { value0: getLinearPriorityLabel(issue.priority) }
              )}
              className={cn(
                'inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded transition hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60',
                className
              )}
            >
              {pending ? (
                <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />
              ) : (
                <LinearPriorityIcon priority={issue.priority} className="size-3.5" />
              )}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {getLinearPriorityLabel(issue.priority)}
        </TooltipContent>
      </Tooltip>
      <PopoverContent className="w-40" align="start" onClick={(e) => e.stopPropagation()}>
        <div className="p-1">
          {PRIORITY_OPTIONS.map((priority) => {
            const active = issue.priority === priority
            return (
              <button
                key={priority}
                type="button"
                onClick={() => handleSelect(priority)}
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-foreground transition hover:bg-accent',
                  active && 'bg-accent/60 font-medium'
                )}
              >
                <LinearPriorityIcon priority={priority} className="size-3.5" />
                <span className="min-w-0 flex-1 truncate">{getLinearPriorityLabel(priority)}</span>
                {active ? <Check className="size-3.5 shrink-0 text-muted-foreground" /> : null}
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
