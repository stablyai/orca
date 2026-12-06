import React, { useEffect, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'

import { cn } from '@/lib/class-names'
import { taskProviderErrorMessage } from '@/lib/work-items/task-provider-error-copy'
import { linearScopeSource } from '@/runtime/linear/linear-host-scope'
import { linearCreateIssue } from '@/runtime/linear/runtime-linear-issue-client'
import { linearTeamStates } from '@/runtime/linear/runtime-linear-project-client'
import { useAppStore } from '@/store/index'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'

export function LinearColumnQuickAdd({
  teamId,
  workspaceId,
  stateId,
  stateBelongsToTeam = false,
  targetStateName,
  priority,
  assigneeId,
  projectId,
  sourceContext,
  onCreated,
  onCancel,
  className
}: {
  teamId: string
  workspaceId?: string
  stateId?: string
  stateBelongsToTeam?: boolean
  targetStateName?: string
  priority?: number
  assigneeId?: string | null
  projectId?: string | null
  sourceContext?: TaskSourceContext | null
  onCreated: () => void
  onCancel: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const providerSettings = sourceContext ?? linearScopeSource(settings)
  const [title, setTitle] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
  }, [])

  const submit = async (): Promise<void> => {
    const trimmed = title.trim()
    if (!trimmed || submitting) {
      return
    }
    setSubmitting(true)
    try {
      // Resolve stateId against the actual target team; refuse to create without the requested status.
      let resolvedStateId = stateBelongsToTeam ? stateId : undefined
      if (targetStateName && !resolvedStateId) {
        try {
          const teamStates = await linearTeamStates(providerSettings, teamId, workspaceId)
          const match = teamStates.find((s) => s.name === targetStateName)
          resolvedStateId = match?.id
        } catch {
          toast.error(
            t(
              'auto.components.TaskPage.linearQuickAddStateLookupFailed',
              'Could not load workflow states for this team. Try again.'
            )
          )
          setSubmitting(false)
          return
        }
        if (!resolvedStateId) {
          toast.error(
            t(
              'auto.components.TaskPage.linearQuickAddStateMissing',
              '"{{value0}}" is not available for the selected team.',
              { value0: targetStateName }
            )
          )
          setSubmitting(false)
          return
        }
      }
      const result = await linearCreateIssue(providerSettings, {
        teamId,
        title: trimmed,
        workspaceId,
        stateId: resolvedStateId,
        priority,
        assigneeId: assigneeId ?? undefined,
        projectId: projectId ?? undefined
      })
      if (result.ok === false) {
        toast.error(
          taskProviderErrorMessage(result) ||
            t('auto.components.TaskPage.linearQuickAddFailed', 'Failed to create Linear issue')
        )
        setSubmitting(false)
        return
      }
      const scope = getLinearSourceScope(providerSettings)
      useAppStore.getState().invalidateLinearIssueLists({ scope })
      useAppStore.getState().recordFeatureInteraction('linear-tasks')
      onCreated()
    } catch {
      toast.error(
        t('auto.components.TaskPage.linearQuickAddFailed', 'Failed to create Linear issue')
      )
      setSubmitting(false)
    }
  }

  return (
    <div
      ref={containerRef}
      className={cn('rounded-md border border-ring/60 bg-card p-2.5 shadow-xs', className)}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        const nextFocus = e.relatedTarget instanceof Node ? e.relatedTarget : null
        if (!title.trim() && !submitting && !containerRef.current?.contains(nextFocus)) {
          onCancel()
        }
      }}
    >
      <div className="flex items-center gap-2">
        <input
          ref={inputRef}
          type="text"
          value={title}
          disabled={submitting}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            } else if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              onCancel()
            }
          }}
          placeholder={t('auto.components.TaskPage.linearQuickAddPlaceholder', 'Issue title...')}
          className="w-full bg-transparent text-[13px] font-medium text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-60"
        />
        {submitting ? (
          <LoaderCircle className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        ) : null}
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-2xs text-muted-foreground">
        <span>
          {t('auto.components.TaskPage.linearQuickAddHint', 'Enter to create · Esc to cancel')}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="rounded px-1.5 py-0.5 text-2xs text-muted-foreground transition hover:bg-accent hover:text-foreground"
          >
            {t('common.cancel', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={submitting || !title.trim()}
            onClick={() => void submit()}
            className="rounded bg-primary px-1.5 py-0.5 text-2xs font-medium text-primary-foreground transition hover:bg-primary/90 disabled:opacity-50"
          >
            {t('common.create', 'Create')}
          </button>
        </div>
      </div>
    </div>
  )
}
