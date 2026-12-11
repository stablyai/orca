import { getLinearSourceScope } from '../../../../store/slices/linear/linear-slice-scope'
import { writeLinearIssue } from '../../../../lib/work-items/linear/linear-issue-write'
import { taskProviderErrorMessage } from '../../../../lib/work-items/task-provider-error-copy'
import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import React, { useState, useRef, useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '../../../../store/index'
import { useTeamStates } from '../../../../lib/work-items/linear/useIssueMetadata'
import { linearUpdateIssue } from '../../../../runtime/linear/runtime-linear-issue-client'
import { toast } from 'sonner'
import { translate } from '../../../../i18n/i18n'
import { useTranslate } from '../../../../i18n/use-translate'
import { Popover, PopoverTrigger, PopoverContent } from '../../../ui/popover'
import { cn } from '../../../../lib/class-names'
import { getLinearStatePillStyle, getLinearStateMarkerStyle } from './linear-state-pill-style'
import { LoaderCircle, ChevronDown } from 'lucide-react'
import { defaultScopeSource } from '../../../../runtime/hosts/selection/default-creation-host'

export function LinearStateCell({
  issue,
  className,
  sourceContext
}: {
  issue: LinearIssue
  className?: string
  sourceContext?: TaskSourceContext | null
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [loadingStates, setLoadingStates] = useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={pending}
          onClick={(e) => e.stopPropagation()}
          className={cn(
            'inline-flex min-w-0 cursor-pointer! items-center gap-1 rounded-full border text-[11px] font-medium transition-[background-color,border-color,color,box-shadow] hover:[--linear-state-pill-current-background:var(--linear-state-pill-hover-background)] hover:[--linear-state-pill-current-border:var(--linear-state-pill-hover-border)] hover:[--linear-state-pill-current-foreground:var(--linear-state-pill-hover-foreground)] hover:ring-1 hover:ring-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default! disabled:opacity-80 [&_*]:cursor-pointer! disabled:[&_*]:cursor-default!',
            className
          )}
          style={{
            ...getLinearStatePillStyle(issue.state.color),
            cursor: pending ? 'default' : 'pointer'
          }}
          aria-label={t(
            'auto.components.TaskPage.d45a910c4a',
            'Change Linear state from {{value0}}',
            {
              value0: issue.state.name
            }
          )}
          aria-busy={pending || loadingStates}
        >
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={getLinearStateMarkerStyle(issue.state.color)}
          />
          <span className="truncate">{issue.state.name}</span>
          {pending || loadingStates ? (
            <LoaderCircle className="size-3 shrink-0 animate-spin opacity-70" />
          ) : (
            <ChevronDown className="size-3 shrink-0 opacity-55" />
          )}
        </button>
      </PopoverTrigger>
      {open ? (
        <LinearStatePickerContent
          issue={issue}
          sourceContext={sourceContext}
          pending={pending}
          onPendingChange={setPending}
          onLoadingChange={setLoadingStates}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </Popover>
  )
}

/** Mounted only while the popover is open so closed rows avoid team-state hooks and store subscriptions. */
function LinearStatePickerContent({
  issue,
  sourceContext,
  pending,
  onPendingChange,
  onLoadingChange,
  onClose
}: {
  issue: LinearIssue
  sourceContext?: TaskSourceContext | null
  pending: boolean
  onPendingChange: (pending: boolean) => void
  onLoadingChange: (loading: boolean) => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const fallbackProviderSettings = useAppStore(
    useShallow((s) => (sourceContext ? null : defaultScopeSource(s.settings)))
  )
  const providerSettings = sourceContext ?? fallbackProviderSettings!
  const states = useTeamStates(issue.team.id, providerSettings, issue.workspaceId)
  const reqRef = useRef(0)
  React.useEffect(() => {
    onLoadingChange(states.loading)
    return () => onLoadingChange(false)
  }, [onLoadingChange, states.loading])
  const currentStateId = states.data.find(
    (s) => s.name === issue.state.name && s.type === issue.state.type
  )?.id
  const handleStateChange = useCallback(
    (stateId: string) => {
      const newState = states.data.find((s) => s.id === stateId)
      if (!newState || stateId === currentStateId || pending) {
        return
      }
      reqRef.current += 1
      const reqId = reqRef.current
      const nextState: LinearIssue['state'] = {
        name: newState.name,
        type: newState.type,
        color: newState.color
      }
      const scope = getLinearSourceScope(providerSettings)
      onPendingChange(true)
      void writeLinearIssue(issue, { state: nextState }, providerSettings, () =>
        linearUpdateIssue(providerSettings, issue.id, { stateId }, issue.workspaceId)
      )
        .then((result) => {
          if (reqId !== reqRef.current) {
            return
          }
          if (result.ok === false) {
            toast.error(
              taskProviderErrorMessage(result) ||
                translate('auto.components.TaskPage.6775c05483', 'Failed to update Linear state')
            )
            return
          }
          useAppStore.getState().invalidateLinearIssueLists({
            scope
          })
          useAppStore.getState().recordFeatureInteraction('linear-tasks')
        })
        .catch(() => {
          if (reqId !== reqRef.current) {
            return
          }
          toast.error(
            translate('auto.components.TaskPage.6775c05483', 'Failed to update Linear state')
          )
        })
        .finally(() => {
          if (reqId === reqRef.current) {
            onPendingChange(false)
          }
        })
    },
    [currentStateId, issue, onPendingChange, pending, providerSettings, states.data]
  )

  return (
    <PopoverContent
      className="popover-scroll-content scrollbar-sleek w-48 p-1"
      align="start"
      onClick={(e) => e.stopPropagation()}
    >
      {states.error ? (
        <div className="px-2 py-3 text-center text-[12px] text-destructive">{states.error}</div>
      ) : states.loading ? (
        <div className="flex items-center gap-2 px-2 py-3 text-[12px] text-muted-foreground">
          <LoaderCircle className="size-3 animate-spin" />
          {t('auto.components.TaskPage.cc13109b5d', 'Loading states')}
        </div>
      ) : states.data.length > 0 ? (
        states.data.map((state) => (
          <button
            key={state.id}
            type="button"
            onClick={() => {
              handleStateChange(state.id)
              onClose()
            }}
            className={cn(
              'flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent',
              currentStateId === state.id && 'bg-accent/50'
            )}
          >
            <span
              className="inline-block size-2 rounded-full"
              style={{
                backgroundColor: state.color
              }}
            />
            {state.name}
          </button>
        ))
      ) : (
        <div className="px-2 py-3 text-center text-[12px] text-muted-foreground">
          {t('auto.components.TaskPage.afc68824ff', 'No states found')}
        </div>
      )}
    </PopoverContent>
  )
}
