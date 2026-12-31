import type { TaskPageGroups } from './task-page-groups'
import { appStoreActions } from '@/store/actions'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import { LinearScopeSelector } from '@/components/task-page/source-selection/linear-scope-selector'
import { TaskPageSourceIconButton } from './SourceIconButton'
import { TaskPagePluginSourceButtons } from './plugin/PluginSourceButtons'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
export function TaskPageSourceBar({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    | 'providerStatus'
    | 'accountScope'
    | 'listOptions'
    | 'sourceState'
    | 'availabilityNotices'
    | 'resumeState'
    | 'jiraDetail'
    | 'jiraLoad'
    | 'linearTeamPicker'
    | 'linearPresentation'
    | 'connectDialogs'
    | 'sourceDisplay'
    | 'composerActions'
  >
}): React.JSX.Element | null {
  const t = useTranslate()
  const { linearConnected, jiraConnected } = groups.providerStatus
  const { linearWorkspaces, selectedLinearWorkspaceId, jiraSites, selectedJiraSiteId } =
    groups.accountScope
  const { visibleSourceOptions } = groups.listOptions
  const { taskSource } = groups.sourceState
  const { taskSourceAvailabilityNoticeByProvider } = groups.availabilityNotices
  const { taskSourceManuallyChangedRef } = groups.resumeState
  const { setSelectedJiraIssueKey, setSelectedJiraIssueFallback } = groups.jiraDetail
  const { setJiraIssues, setJiraLoading, setJiraError } = groups.jiraLoad
  const { defaultLinearTeamSelection, linearTeamSelection, linearTeamOptions } =
    groups.linearTeamPicker
  const { selectedLinearTeamForExternalLink } = groups.linearPresentation
  const { setLinearConnectOpen } = groups.connectDialogs
  const { taskSourceContextSummary } = groups.sourceDisplay
  const { handleLinearWorkspaceChange, handleLinearTeamSelectionChange, handleLinearScopeOpen } =
    groups.composerActions
  const { openTaskPage, updateSettings, selectJiraSite } = appStoreActions
  return (
    <>
      <div
        className="flex shrink-0 items-center rounded-md border border-border p-0.5"
        data-contextual-tour-target="tasks-source-filters"
      >
        {visibleSourceOptions.map((source) => {
          const sourceAvailabilityNotice = taskSourceAvailabilityNoticeByProvider[source.id] ?? null
          return (
            <TaskPageSourceIconButton
              key={source.id}
              label={sourceAvailabilityNotice?.label ?? source.label}
              active={taskSource === source.id}
              disabled={Boolean(source.disabled || sourceAvailabilityNotice?.blocking)}
              dataTaskSource={source.id}
              onSelect={() => {
                if (sourceAvailabilityNotice?.blocking) {
                  return
                }
                taskSourceManuallyChangedRef.current = true
                openTaskPage(
                  {
                    taskSource: source.id
                  },
                  {
                    recordTasksInteraction: false
                  }
                )
                void updateSettings({
                  defaultTaskSource: source.id,
                  defaultPluginTaskSource: null
                }).catch(() => {
                  toast.error(
                    t('auto.components.TaskPage.609532fae7', 'Failed to save default task source.')
                  )
                })
              }}
            >
              <source.Icon className="size-3.5" />
            </TaskPageSourceIconButton>
          )
        })}
        <TaskPagePluginSourceButtons activeKey={null} />
      </div>
      {taskSource === 'linear' && linearConnected ? (
        <div className="flex min-w-0 items-center gap-1.5" title={taskSourceContextSummary.title}>
          <LinearScopeSelector
            className="h-7 min-w-0 shrink"
            workspaces={linearWorkspaces}
            selectedWorkspaceId={selectedLinearWorkspaceId}
            teams={linearTeamOptions}
            selectedTeamIds={linearTeamSelection}
            teamSelectionIsStickyAll={defaultLinearTeamSelection == null}
            onWorkspaceChange={handleLinearWorkspaceChange}
            onTeamSelectionChange={handleLinearTeamSelectionChange}
            onAddTeamAccess={() => setLinearConnectOpen(true)}
            onOpen={handleLinearScopeOpen}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A disabled button gets no pointer events or focus, so the span carries the tooltip. */}
              <span
                className="inline-flex rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                aria-disabled={selectedLinearTeamForExternalLink ? undefined : true}
                tabIndex={selectedLinearTeamForExternalLink ? undefined : 0}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-toolbar"
                  onClick={(event) => {
                    if (!selectedLinearTeamForExternalLink?.url) {
                      return
                    }
                    openAppHttpLink(selectedLinearTeamForExternalLink.url, { event })
                  }}
                  disabled={!selectedLinearTeamForExternalLink}
                  aria-label={
                    selectedLinearTeamForExternalLink
                      ? t('auto.components.TaskPage.246bd64aed', 'Open {{value0}} in Linear', {
                          value0: selectedLinearTeamForExternalLink.name
                        })
                      : t(
                          'auto.components.TaskPage.8029e2bd4d',
                          'Select one Linear team to open in Linear'
                        )
                  }
                >
                  <ExternalLink className="size-3.5" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              {selectedLinearTeamForExternalLink
                ? t('auto.components.TaskPage.246bd64aed', 'Open {{value0}} in Linear', {
                    value0: selectedLinearTeamForExternalLink.name
                  })
                : t('auto.components.TaskPage.2af3ab5c58', 'Select one team to open in Linear')}
            </TooltipContent>
          </Tooltip>
        </div>
      ) : null}
      {taskSource === 'jira' && jiraConnected ? (
        <div className="flex min-w-0 items-center gap-1.5" title={taskSourceContextSummary.title}>
          {jiraSites.length > 1 ? (
            <Select
              value={selectedJiraSiteId ?? undefined}
              onValueChange={(value) => {
                setSelectedJiraIssueKey(null)
                setSelectedJiraIssueFallback(null)
                setJiraIssues([])
                setJiraError(null)
                setJiraLoading(true)
                void selectJiraSite(value).catch(() => {
                  toast.error(
                    t('auto.components.TaskPage.d09b7631b7', 'Failed to switch Jira site.')
                  )
                })
              }}
            >
              <SelectTrigger
                size="xs"
                aria-label={t('auto.components.TaskPage.jiraSiteLabel', 'Jira site')}
                className="max-w-55 min-w-0"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">
                  {t('auto.components.TaskPage.e592d99051', 'All Jira sites')}
                </SelectItem>
                {jiraSites.map((site) => (
                  <SelectItem key={site.id} value={site.id}>
                    {site.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
