import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, LoaderCircle, Search, UserRound } from 'lucide-react'
import { toast } from 'sonner'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { writeLinearIssue } from '@/lib/work-items/linear/linear-issue-write'
import { useTeamMembers } from '@/lib/work-items/linear/useIssueMetadata'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { linearUpdateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { useAppStore } from '@/store/index'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { translateUnassignedLabel } from '@/i18n/unassigned-label'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'

function LinearInlineAssigneeMenu({
  issue,
  sourceContext,
  onSelect,
  pending
}: {
  issue: LinearIssue
  sourceContext?: TaskSourceContext | null
  onSelect: (assignee: LinearIssue['assignee'] | undefined, assigneeId: string | null) => void
  pending: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const providerSettings = sourceContext ?? defaultScopeSource(settings)
  const members = useTeamMembers(issue.team.id, providerSettings, issue.workspaceId)
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) {
      return members.data
    }
    return members.data.filter((m) => m.displayName.toLowerCase().includes(trimmed))
  }, [members.data, query])

  return (
    <div onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-1.5 border-b border-border/60 px-2 py-1.5">
        <Search className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('auto.components.TaskPage.linearSearchAssignee', 'Assign to...')}
          className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          autoFocus
        />
      </div>
      <div className="max-h-60 overflow-y-auto scrollbar-sleek p-1">
        <button
          type="button"
          disabled={pending}
          onClick={() => onSelect(undefined, null)}
          className={cn(
            'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-muted-foreground transition hover:bg-accent hover:text-foreground',
            !issue.assignee && 'bg-accent/60 font-medium text-foreground'
          )}
        >
          <UserRound className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{translateUnassignedLabel()}</span>
          {!issue.assignee ? <Check className="size-3.5 shrink-0" /> : null}
        </button>
        {members.error ? (
          <div className="px-2 py-3 text-center text-xs text-destructive">{members.error}</div>
        ) : members.loading ? (
          <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
            <LoaderCircle className="size-3.5 animate-spin" />
            {t('auto.components.LinearItemDrawer.b2376d0179', 'Loading members')}
          </div>
        ) : (
          filtered.map((member) => {
            const active = issue.assignee?.id === member.id
            return (
              <button
                key={member.id}
                type="button"
                disabled={pending}
                onClick={() =>
                  onSelect(
                    {
                      id: member.id,
                      displayName: member.displayName,
                      avatarUrl: member.avatarUrl
                    },
                    member.id
                  )
                }
                className={cn(
                  'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-foreground transition hover:bg-accent',
                  active && 'bg-accent/60 font-medium'
                )}
              >
                {member.avatarUrl ? (
                  <img
                    src={member.avatarUrl}
                    alt=""
                    className="size-4 shrink-0 rounded-full object-cover"
                  />
                ) : (
                  <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-muted text-3xs font-medium text-muted-foreground">
                    {member.displayName.charAt(0).toUpperCase()}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate">{member.displayName}</span>
                {active ? <Check className="size-3.5 shrink-0 text-muted-foreground" /> : null}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}

export function LinearInlineAssigneePicker({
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
    (assignee: LinearIssue['assignee'] | undefined, assigneeId: string | null) => {
      setOpen(false)
      if (pending || (issue.assignee?.id ?? null) === assigneeId) {
        return
      }
      reqRef.current += 1
      const reqId = reqRef.current
      const scope = getLinearSourceScope(providerSettings)
      setPending(true)
      void writeLinearIssue(issue, { assignee }, providerSettings, () =>
        linearUpdateIssue(providerSettings, issue.id, { assigneeId }, issue.workspaceId)
      )
        .then((result) => {
          if (reqId !== reqRef.current) {
            return
          }
          if (result.ok === false) {
            toast.error(
              taskProviderErrorMessage(result) ||
                translate(
                  'auto.components.TaskPage.linearAssigneeUpdateFailed',
                  'Failed to update assignee'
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
                'auto.components.TaskPage.linearAssigneeUpdateFailed',
                'Failed to update assignee'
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

  const assigneeLabel = issue.assignee?.displayName ?? translateUnassignedLabel()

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
                'auto.components.TaskPage.linearChangeAssignee',
                'Assignee: {{value0}}',
                { value0: assigneeLabel }
              )}
              className={cn(
                'inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/60 bg-muted/40 text-3xs font-medium text-muted-foreground transition hover:scale-105 hover:ring-2 hover:ring-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
                !issue.assignee && 'border-dashed opacity-70 hover:opacity-100',
                className
              )}
            >
              {pending ? (
                <LoaderCircle className="size-3 animate-spin" />
              ) : issue.assignee?.avatarUrl ? (
                <img
                  src={issue.assignee.avatarUrl}
                  alt={issue.assignee.displayName}
                  className="size-5 rounded-full object-cover"
                />
              ) : issue.assignee?.displayName ? (
                <span>{issue.assignee.displayName.charAt(0).toUpperCase()}</span>
              ) : (
                <UserRound className="size-3" />
              )}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {assigneeLabel}
        </TooltipContent>
      </Tooltip>
      <PopoverContent className="w-56" align="end" onClick={(e) => e.stopPropagation()}>
        {open ? (
          <LinearInlineAssigneeMenu
            issue={issue}
            sourceContext={sourceContext}
            onSelect={handleSelect}
            pending={pending}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  )
}
