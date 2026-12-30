import type { TaskPageGroups } from '../../task-page-groups'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Sparkles, Square } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'

export function TaskPageJiraIssueTitleField({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    'newJiraIssue' | 'newJiraIssueTarget' | 'jiraIssueActions' | 'jiraSummary'
  >
}): React.JSX.Element {
  const t = useTranslate()
  const { newJiraIssueTitle, newJiraIssueBody, newJiraIssueSubmitting } = groups.newJiraIssue
  const { newJiraIssueTargetProject } = groups.newJiraIssueTarget
  const { handleCreateNewJiraIssue } = groups.jiraIssueActions
  const {
    handleNewJiraIssueTitleChange,
    newJiraIssueSummaryGenerating,
    newJiraIssueSummaryAvailable,
    newJiraIssueSummaryError,
    handleGenerateNewJiraIssueSummary,
    handleCancelNewJiraIssueSummaryGeneration
  } = groups.jiraSummary
  const generateDisabled =
    !newJiraIssueBody.trim() || !newJiraIssueTargetProject?.siteId || newJiraIssueSubmitting
  return (
    <div className="flex flex-col gap-1">
      <label
        htmlFor="new-jira-issue-title"
        className="text-[11px] font-medium text-muted-foreground"
      >
        {t('auto.components.TaskPage.16cba35bee', 'Title')}
      </label>
      <div className="flex items-center gap-1">
        <Input
          id="new-jira-issue-title"
          autoFocus
          value={newJiraIssueTitle}
          onChange={(e) => handleNewJiraIssueTitleChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              // The dialog submits on Ctrl/Cmd+Enter, which this Enter can be.
              e.stopPropagation()
              void handleCreateNewJiraIssue()
            }
          }}
          placeholder={t('auto.components.TaskPage.578f730c16', 'Short summary')}
          disabled={newJiraIssueSubmitting}
        />
        {!newJiraIssueSummaryAvailable ? null : newJiraIssueSummaryGenerating ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => handleCancelNewJiraIssueSummaryGeneration()}
                aria-label={t('components.jiraIssueTitleField.stop', 'Stop generating title')}
                className="group"
              >
                <LoadingSpinner className="size-3.5 group-hover:hidden group-focus-visible:hidden" />
                <Square className="hidden size-3.5 fill-current group-hover:block group-focus-visible:block" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('components.jiraIssueTitleField.generating', 'Generating title. Click to stop.')}
            </TooltipContent>
          </Tooltip>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={generateDisabled}
                onClick={() => void handleGenerateNewJiraIssueSummary()}
                aria-label={t(
                  'components.jiraIssueTitleField.generate',
                  'Generate title from description'
                )}
              >
                <Sparkles className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t('components.jiraIssueTitleField.generate', 'Generate title from description')}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {newJiraIssueSummaryError ? (
        <p role="alert" className="text-xs text-destructive">
          {newJiraIssueSummaryError}
        </p>
      ) : null}
    </div>
  )
}
