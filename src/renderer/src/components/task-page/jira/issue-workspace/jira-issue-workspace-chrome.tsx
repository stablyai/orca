import { useState } from 'react'
import { ArrowRight, LoaderCircle, X } from 'lucide-react'
import { SendToBotMenuItem, TaskStartSplit } from '@/components/bots/send-to-bot/TaskStartSplit'
import { jiraSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { JiraIssueAssigneeControl } from '@/components/task-page/jira/issue-workspace/jira-issue-assignee-control'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { JiraIssueTransitionControl } from './jira-issue-transition-control'
import { useTranslate } from '@/i18n/use-translate'
import { RelativeTimeLabel } from '@/components/relative-time-label'
import type {
  JiraIssue,
  JiraIssueUpdate,
  JiraMutationResult,
  JiraPriority,
  JiraTransition
} from '../../../../../../shared/jira/jira-types'

export function JiraIssueWorkspaceHeader({
  displayed,
  issueLoading,
  onUse,
  hasReachableBot,
  onClose
}: {
  displayed: JiraIssue
  issueLoading: boolean
  onUse: (issue: JiraIssue) => void
  hasReachableBot: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  // Label the site by host: siteName is the connected account's name and read as the last editor.
  const siteHost = URL.parse(displayed.url)?.host
  return (
    <div className="flex-none border-b border-border/50 bg-muted/30 px-4 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
            <span className="font-mono">{displayed.key}</span>
            {siteHost ? <span>{siteHost}</span> : null}
            <span>{displayed.project.key}</span>
            <span>
              <RelativeTimeLabel at={displayed.updatedAt} />
            </span>
            {issueLoading ? <LoaderCircle className="size-3 animate-spin" /> : null}
          </div>
          <h2 className="mt-1 text-[20px] font-semibold leading-tight text-foreground">
            {displayed.title}
          </h2>
        </div>
        <TaskStartSplit
          size="icon-sm"
          groupClassName="hidden shrink-0 sm:flex"
          menuLabel={t('bots.sendTask.moreWorkspaceActions', 'More workspace actions')}
          menu={
            hasReachableBot ? (
              <SendToBotMenuItem target={jiraSendTarget(displayed, 'detail')} />
            ) : null
          }
        >
          <Button
            onClick={() => onUse(displayed)}
            className="hidden shrink-0 gap-2 sm:inline-flex"
            size="sm"
          >
            {t('auto.components.JiraIssueWorkspace.2441be6f9f', 'Start workspace')}
            <ArrowRight className="size-4" />
          </Button>
        </TaskStartSplit>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="shrink-0"
              onClick={onClose}
              aria-label={t(
                'auto.components.JiraIssueWorkspace.76513c7898',
                'Close Jira issue preview'
              )}
            >
              <X className="size-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.JiraIssueWorkspace.7a96985ca0', 'Close')}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}

export function JiraIssueMetadataBar({
  displayed,
  pendingFields,
  transitions,
  transitionsLoading,
  transitionsError,
  reloadTransitions,
  issueScope,
  priorities,
  sourceContext,
  owner,
  runtimeContextKey,
  mutateIssue
}: {
  displayed: JiraIssue
  pendingFields: ReadonlySet<string>
  transitions: JiraTransition[]
  transitionsLoading: boolean
  transitionsError: string | null
  reloadTransitions: () => void
  issueScope: string | null
  priorities: JiraPriority[]
  sourceContext?: TaskSourceContext | null
  owner: RuntimeClientTarget
  runtimeContextKey: string
  mutateIssue: (
    field: string,
    updates: JiraIssueUpdate,
    optimistic?: Partial<JiraIssue>
  ) => Promise<JiraMutationResult>
}): React.JSX.Element {
  const t = useTranslate()
  const [priorityOpen, setPriorityOpen] = useState(false)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 px-4 py-2.5">
      <JiraIssueTransitionControl
        key={`${displayed.siteId ?? ''}:${displayed.key}`}
        issue={displayed}
        transitions={transitions}
        loading={transitionsLoading}
        error={transitionsError}
        pending={pendingFields.size > 0}
        onRetry={reloadTransitions}
        issueScope={issueScope}
        onTransition={(updates, transition) =>
          mutateIssue('transition', updates, { status: transition.to })
        }
      />

      <Popover open={priorityOpen} onOpenChange={setPriorityOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={pendingFields.has('priority')}
            className="rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition hover:bg-muted/40 disabled:opacity-50"
          >
            {displayed.priority?.name ??
              t('auto.components.JiraIssueWorkspace.51bed73f88', 'No priority')}
            {pendingFields.has('priority') ? (
              <LoaderCircle className="ml-1 inline size-3 animate-spin" />
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent className="popover-scroll-content scrollbar-sleek w-48 p-1" align="start">
          <button
            type="button"
            onClick={() => {
              setPriorityOpen(false)
              void mutateIssue('priority', { priorityId: null }, { priority: undefined })
            }}
            className="flex w-full items-center rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent"
          >
            {t('auto.components.JiraIssueWorkspace.51bed73f88', 'No priority')}
          </button>
          {priorities.map((priority) => (
            <button
              key={priority.id}
              type="button"
              onClick={() => {
                setPriorityOpen(false)
                void mutateIssue('priority', { priorityId: priority.id }, { priority })
              }}
              className="flex w-full items-center rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent"
            >
              {priority.name}
            </button>
          ))}
        </PopoverContent>
      </Popover>

      <JiraIssueAssigneeControl
        issue={displayed}
        disabled={pendingFields.size > 0}
        sourceContext={sourceContext}
        owner={owner}
        runtimeContextKey={runtimeContextKey}
        mutateIssue={mutateIssue}
      />
    </div>
  )
}
