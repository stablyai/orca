import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, LoaderCircle, Search } from 'lucide-react'
import { toast } from 'sonner'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { writeLinearIssue } from '@/lib/work-items/linear/linear-issue-write'
import { useTeamStates } from '@/lib/work-items/linear/useIssueMetadata'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { linearScopeSource } from '@/runtime/linear/linear-host-scope'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { useAppStore } from '@/store/index'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { LinearStatusIcon } from './linear-status-icon'

function LinearInlineStatusMenu({
  issue,
  sourceContext,
  onSelect,
  pending
}: {
  issue: LinearIssue
  sourceContext?: TaskSourceContext | null
  onSelect: (stateId: string, nextState: LinearIssue['state']) => void
  pending: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const providerSettings = sourceContext ?? linearScopeSource(settings)
  const states = useTeamStates(issue.team.id, providerSettings, issue.workspaceId)
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) {
      return states.data
    }
    return states.data.filter((s) => s.name.toLowerCase().includes(trimmed))
  }, [query, states.data])

  const currentStateId = states.data.find(
    (s) => s.name === issue.state.name && s.type === issue.state.type
  )?.id

  return (
    <div onClick={(e) => e.stopPropagation()}>
      {states.data.length > 6 ? (
        <div className="mb-1 flex items-center gap-1.5 border-b border-border/60 px-2 py-1.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('auto.components.TaskPage.linearSearchStatus', 'Change status...')}
            className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
            autoFocus
          />
        </div>
      ) : null}
      <div className="max-h-60 overflow-y-auto scrollbar-sleek p-1">
        {states.error ? (
          <div className="px-2 py-3 text-center text-xs text-destructive">{states.error}</div>
        ) : states.loading ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />
            {t('auto.components.TaskPage.cc13109b5d', 'Loading states')}
          </div>
        ) : filtered.length > 0 ? (
          filtered.map((state) => {
            const active = currentStateId === state.id
            return (
              <button
                key={state.id}
                type="button"
                disabled={pending}
                onClick={() =>
                  onSelect(state.id, {
                    name: state.name,
                    type: state.type,
                    color: state.color
                  })
                }
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-foreground transition hover:bg-accent',
                  active && 'bg-accent/60 font-medium'
                )}
              >
                <LinearStatusIcon type={state.type} color={state.color} />
                <span className="min-w-0 flex-1 truncate">{state.name}</span>
                {active ? <Check className="size-3.5 shrink-0 text-muted-foreground" /> : null}
              </button>
            )
          })
        ) : (
          <div className="px-2 py-3 text-center text-xs text-muted-foreground">
            {t('auto.components.LinearItemDrawer.780ea6ed89', 'No states found')}
          </div>
        )}
      </div>
    </div>
  )
}

export function LinearInlineStatusPicker({
  issue,
  sourceContext,
  showLabel = false,
  disabled = false,
  className
}: {
  issue: LinearIssue
  sourceContext?: TaskSourceContext | null
  showLabel?: boolean
  disabled?: boolean
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const providerSettings = sourceContext ?? linearScopeSource(settings)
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
    (stateId: string, nextState: LinearIssue['state']) => {
      setOpen(false)
      if (
        disabled ||
        pending ||
        (issue.state.name === nextState.name && issue.state.type === nextState.type)
      ) {
        return
      }
      reqRef.current += 1
      const reqId = reqRef.current
      const scope = getLinearSourceScope(providerSettings)
      setPending(true)
      void writeLinearIssue(issue, { state: nextState }, providerSettings, () =>
        linearUpdateIssue(providerSettings, issue.id, { stateId }, issue.workspaceId)
      )
        .then((result) => {
          if (result.ok === false) {
            toast.error(
              taskProviderErrorMessage(result) ||
                translate('auto.components.TaskPage.6775c05483', 'Failed to update Linear state')
            )
            return
          }
          useAppStore.getState().invalidateLinearIssueLists({ scope })
          useAppStore.getState().recordFeatureInteraction('linear-tasks')
        })
        .catch(() => {
          toast.error(
            translate('auto.components.TaskPage.6775c05483', 'Failed to update Linear state')
          )
        })
        .finally(() => {
          if (reqId === reqRef.current) {
            setPending(false)
          }
        })
    },
    [disabled, issue, pending, providerSettings]
  )

  const trigger = (
    <button
      type="button"
      disabled={disabled || pending}
      onClick={(e) => e.stopPropagation()}
      aria-label={t('auto.components.TaskPage.d45a910c4a', 'Change Linear state from {{value0}}', {
        value0: issue.state.name
      })}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center rounded transition hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60',
        showLabel ? 'gap-1.5 px-1.5 py-0.5 text-xs text-foreground' : 'size-5',
        className
      )}
    >
      {pending ? (
        <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />
      ) : (
        <LinearStatusIcon type={issue.state.type} color={issue.state.color} />
      )}
      {showLabel ? <span className="truncate">{issue.state.name}</span> : null}
    </button>
  )

  return (
    <Popover open={!disabled && open} onOpenChange={(nextOpen) => setOpen(!disabled && nextOpen)}>
      {showLabel ? (
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {issue.state.name}
          </TooltipContent>
        </Tooltip>
      )}
      <PopoverContent className="w-52" align="start" onClick={(e) => e.stopPropagation()}>
        {open ? (
          <LinearInlineStatusMenu
            issue={issue}
            sourceContext={sourceContext}
            onSelect={handleSelect}
            pending={disabled || pending}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
