import { LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { JiraIssueAssigneeControl } from '@/components/task-page/jira/issue-workspace/jira-issue-assignee-control'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../../shared/work-items/task-source-context'
import { JiraIssueTransitionControl } from './jira-issue-transition-control'
import { TaskStartSplitButton } from '@/components/task-page/task-start-menu'
import type { JiraStartMode } from '../listing/jira-start-mode-storage'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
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
  startMode,
  onClose
}: {
  displayed: JiraIssue
  issueLoading: boolean
  onUse: (issue: JiraIssue) => void
  startMode: JiraStartMode
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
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
            <span>{formatUiRelativeTimeFromDate(displayed.updatedAt, undefined, intlLocale)}</span>
            {issueLoading ? <LoaderCircle className="size-3 animate-spin" /> : null}
          </div>
          <h2 className="mt-1 text-[20px] font-semibold leading-tight text-foreground">
            {displayed.title}
          </h2>
        </div>
        <TaskStartSplitButton
          source={{ provider: 'jira', ...displayed }}
          label={t('auto.components.JiraIssueWorkspace.2441be6f9f', 'Start workspace')}
          ariaLabel={t('auto.components.JiraIssueWorkspace.2441be6f9f', 'Start workspace')}
          onStartWorkspace={() => onUse(displayed)}
          primary={startMode}
          groupClassName="hidden shrink-0 sm:flex"
        />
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
  pendingField,
  transitions,
  transitionsLoading,
  transitionsError,
  reloadTransitions,
  priorities,
  sourceContext,
  owner,
  runtimeContextKey,
  mutateIssue
}: {
  displayed: JiraIssue
  pendingField: string | null
  transitions: JiraTransition[]
  transitionsLoading: boolean
  transitionsError: string | null
  reloadTransitions: () => void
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
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 px-4 py-2.5">
      <JiraIssueTransitionControl
        key={`${displayed.siteId ?? ''}:${displayed.key}`}
        issue={displayed}
        transitions={transitions}
        loading={transitionsLoading}
        error={transitionsError}
        pending={pendingField !== null}
        onRetry={reloadTransitions}
        onTransition={(updates, transition) =>
          mutateIssue('transition', updates, { status: transition.to })
        }
      />

      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            disabled={pendingField === 'priority'}
            className="rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition hover:bg-muted/40 disabled:opacity-50"
          >
            {displayed.priority?.name ??
              t('auto.components.JiraIssueWorkspace.51bed73f88', 'No priority')}
            {pendingField === 'priority' ? (
              <LoaderCircle className="ml-1 inline size-3 animate-spin" />
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent className="popover-scroll-content scrollbar-sleek w-48 p-1" align="start">
          <button
            type="button"
            onClick={() =>
              void mutateIssue('priority', { priorityId: null }, { priority: undefined })
            }
            className="flex w-full items-center rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent"
          >
            {t('auto.components.JiraIssueWorkspace.51bed73f88', 'No priority')}
          </button>
          {priorities.map((priority) => (
            <button
              key={priority.id}
              type="button"
              onClick={() =>
                void mutateIssue('priority', { priorityId: priority.id }, { priority })
              }
              className="flex w-full items-center rounded-sm px-2 py-1.5 text-left text-[12px] hover:bg-accent"
            >
              {priority.name}
            </button>
          ))}
        </PopoverContent>
      </Popover>

      <JiraIssueAssigneeControl
        issue={displayed}
        disabled={pendingField !== null}
        sourceContext={sourceContext}
        owner={owner}
        runtimeContextKey={runtimeContextKey}
        mutateIssue={mutateIssue}
      />
    </div>
  )
}
