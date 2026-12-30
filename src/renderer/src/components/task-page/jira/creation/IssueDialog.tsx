import type { TaskPageGroups } from '../../task-page-groups'
import { useId } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useTranslate } from '@/i18n/use-translate'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { getJiraProjectPickerDisplayLabel as getJiraProjectDisplayLabel } from '@/components/task-page/jira/project-selection/jira-project-picker-filter'
import { ChevronDown, Check, LoaderCircle, RefreshCw } from 'lucide-react'
import { TaskPageJiraIssueTitleField } from './IssueTitleField'
import {
  Command,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandItem
} from '@/components/ui/command'
import { getJiraProjectSelectionKey } from '@/components/task-page/jira/task-page-jira-project-selection'
import { cn } from '@/lib/class-names'
import { isJiraScalarUserCreateField } from '@/components/task-page/jira/creation/task-page-jira-create-fields'
import { TaskPageJiraIssueAssigneeField } from './IssueAssigneeField'
import { TaskPageJiraIssueUserField } from './IssueUserField'
import { JiraIssueCreateField } from './JiraIssueCreateField'
import { JiraIssueTypeSelect } from './JiraIssueTypeSelect'
export function TaskPageJiraIssueDialog({
  groups
}: {
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'providerStatus'
    | 'sourceHosts'
    | 'jiraCreateOptions'
    | 'newJiraIssue'
    | 'newJiraIssueTarget'
    | 'jiraIssueActions'
    | 'jiraSummary'
  >
}): React.JSX.Element | null {
  const t = useTranslate()
  const issueTypeLabelId = useId()
  const descriptionFieldId = useId()
  const customFieldIdPrefix = useId()
  const { submitShortcutLabel } = groups.taskPage
  const { providerRuntimeContextKey } = groups.providerStatus
  const { jiraTaskSourceContext } = groups.sourceHosts
  const {
    availableJiraIssueTypes,
    jiraIssueTypesLoading,
    jiraCreateFieldsLoading,
    jiraCreateFieldsError,
    setJiraCreateFieldsRetryNonce
  } = groups.jiraCreateOptions
  const {
    newJiraIssueOpen,
    setNewJiraIssueOpen,
    newJiraIssueTitle,
    newJiraIssueBody,
    setNewJiraIssueBody,
    newJiraIssueProjectComboboxOpen,
    newJiraIssueProjectQuery,
    setNewJiraIssueProjectQuery,
    newJiraIssueProjectCommandValue,
    setNewJiraIssueProjectCommandValue,
    newJiraIssueTypeId,
    setNewJiraIssueTypeId,
    newJiraIssueSubmitting,
    newJiraIssueProjectSearchInputRef,
    newJiraIssueCustomFieldValues,
    setNewJiraIssueCustomFieldValues
  } = groups.newJiraIssue
  const {
    includeJiraSiteNameInProjectLabel,
    sortedAvailableJiraProjects,
    filteredNewJiraIssueProjects,
    newJiraIssueTargetProject,
    newJiraIssueTargetProjectSelectionKey,
    newJiraIssueTargetType,
    visibleJiraCreateFields,
    hasMissingJiraCreateField,
    handleNewJiraIssueProjectComboboxOpenChange,
    handleNewJiraIssueProjectSelect,
    handleNewJiraIssueProjectTriggerKeyDown
  } = groups.newJiraIssueTarget
  const { handleCreateNewJiraIssue } = groups.jiraIssueActions
  return (
    <Dialog
      open={newJiraIssueOpen}
      onOpenChange={(open) => {
        if (!newJiraIssueSubmitting) {
          setNewJiraIssueOpen(open)
        }
      }}
    >
      <DialogContent
        className="sm:max-w-lg"
        onKeyDown={(event) => {
          if (isScreenSubmitShortcut(event)) {
            event.preventDefault()
            void handleCreateNewJiraIssue()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('auto.components.TaskPage.0c11ca0b6d', 'New Jira issue')}</DialogTitle>
          <DialogDescription>
            {newJiraIssueTargetProject
              ? t('auto.components.TaskPage.0f7b0d964a', 'Creates a new issue in {{value0}}.', {
                  value0: newJiraIssueTargetProject.key
                })
              : t(
                  'auto.components.TaskPage.e178c0a953',
                  'Choose a Jira project before creating the issue.'
                )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                {t('auto.components.TaskPage.00022ec0ba', 'Project')}
              </label>
              <Popover
                open={newJiraIssueProjectComboboxOpen}
                onOpenChange={handleNewJiraIssueProjectComboboxOpenChange}
              >
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    role="combobox"
                    aria-expanded={newJiraIssueProjectComboboxOpen}
                    onKeyDown={handleNewJiraIssueProjectTriggerKeyDown}
                    disabled={newJiraIssueSubmitting || sortedAvailableJiraProjects.length === 0}
                    className="h-9 w-full justify-between px-3 text-left text-xs font-normal"
                  >
                    {newJiraIssueTargetProject ? (
                      <span className="min-w-0 truncate">
                        {getJiraProjectDisplayLabel(
                          newJiraIssueTargetProject,
                          includeJiraSiteNameInProjectLabel
                        )}
                      </span>
                    ) : (
                      <span className="min-w-0 truncate text-muted-foreground">
                        {t('auto.components.TaskPage.00022ec0ba', 'Project')}
                      </span>
                    )}
                    <ChevronDown className="size-3.5 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className="w-[var(--radix-popover-trigger-width)] min-w-[18rem] p-0"
                  onOpenAutoFocus={(event) => event.preventDefault()}
                >
                  <Command
                    shouldFilter={false}
                    value={newJiraIssueProjectCommandValue}
                    onValueChange={setNewJiraIssueProjectCommandValue}
                  >
                    <CommandInput
                      ref={newJiraIssueProjectSearchInputRef}
                      placeholder={t('auto.components.TaskPage.cfb56a7868', 'Search projects...')}
                      value={newJiraIssueProjectQuery}
                      onValueChange={setNewJiraIssueProjectQuery}
                    />
                    <CommandList className="max-h-56">
                      <CommandEmpty>
                        {t('auto.components.TaskPage.93c57f15e5', 'No projects found.')}
                      </CommandEmpty>
                      {filteredNewJiraIssueProjects.map((project) => {
                        const selectionKey = getJiraProjectSelectionKey(project)
                        const selected = selectionKey === newJiraIssueTargetProjectSelectionKey
                        return (
                          <CommandItem
                            key={selectionKey}
                            value={selectionKey}
                            onSelect={() => handleNewJiraIssueProjectSelect(selectionKey)}
                            className="items-center gap-2 px-3 py-2 text-xs"
                          >
                            <Check
                              className={cn(
                                'size-3.5 text-foreground',
                                selected ? 'opacity-100' : 'opacity-0'
                              )}
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {getJiraProjectDisplayLabel(
                                project,
                                includeJiraSiteNameInProjectLabel
                              )}
                            </span>
                          </CommandItem>
                        )
                      })}
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>
            <div className="flex flex-col gap-1">
              <label
                id={issueTypeLabelId}
                className="text-[11px] font-medium text-muted-foreground"
              >
                {t('auto.components.TaskPage.ae592fee62', 'Issue type')}
              </label>
              <JiraIssueTypeSelect
                issueTypes={availableJiraIssueTypes}
                value={newJiraIssueTypeId ?? newJiraIssueTargetType?.id ?? undefined}
                onChange={setNewJiraIssueTypeId}
                labelId={issueTypeLabelId}
                loading={jiraIssueTypesLoading}
                disabled={newJiraIssueSubmitting}
              />
            </div>
          </div>
          <TaskPageJiraIssueTitleField groups={groups} />
          <div className="flex flex-col gap-1">
            <label
              htmlFor={descriptionFieldId}
              className="text-[11px] font-medium text-muted-foreground"
            >
              {t('auto.components.TaskPage.f161bf9ede', 'Description (optional)')}
            </label>
            <textarea
              id={descriptionFieldId}
              value={newJiraIssueBody}
              onChange={(e) => setNewJiraIssueBody(e.target.value)}
              placeholder={t('auto.components.TaskPage.34d97ca682', "What's going on?")}
              rows={6}
              disabled={newJiraIssueSubmitting}
              className="w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 resize-none max-h-60 overflow-y-auto scrollbar-sleek"
            />
          </div>
          <TaskPageJiraIssueAssigneeField groups={groups} />
          {jiraCreateFieldsLoading && visibleJiraCreateFields.length === 0 ? (
            <div className="flex items-center gap-2 rounded-md border border-border/50 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              {t('auto.components.TaskPage.cbcdcbe244', 'Loading required Jira fields…')}
            </div>
          ) : null}
          {jiraCreateFieldsError ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
            >
              <span className="min-w-0 flex-1">{jiraCreateFieldsError}</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setJiraCreateFieldsRetryNonce((n) => n + 1)}
                disabled={jiraCreateFieldsLoading || newJiraIssueSubmitting}
                className="shrink-0"
              >
                {jiraCreateFieldsLoading ? (
                  <LoaderCircle className="size-3 animate-spin" />
                ) : (
                  <RefreshCw className="size-3" />
                )}
                {t('auto.components.TaskPage.0bfbf62f75', 'Retry')}
              </Button>
            </div>
          ) : null}
          {visibleJiraCreateFields.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {visibleJiraCreateFields.map((field) => {
                const fieldValue = newJiraIssueCustomFieldValues[field.key] ?? ''
                const fieldLabelId = `${customFieldIdPrefix}-${field.key}`
                const setFieldValue = (value: string): void =>
                  setNewJiraIssueCustomFieldValues((prev) => ({ ...prev, [field.key]: value }))
                return (
                  <div key={field.key} className="flex min-w-0 flex-col gap-1">
                    <label
                      id={fieldLabelId}
                      className="text-[11px] font-medium text-muted-foreground"
                    >
                      {field.name}
                    </label>
                    {isJiraScalarUserCreateField(field) && !field.allowedValues?.length ? (
                      jiraTaskSourceContext ? (
                        <TaskPageJiraIssueUserField
                          key={JSON.stringify([
                            providerRuntimeContextKey,
                            newJiraIssueTargetProjectSelectionKey
                          ])}
                          providerSettings={jiraTaskSourceContext}
                          siteId={newJiraIssueTargetProject?.siteId}
                          value={fieldValue}
                          onChange={setFieldValue}
                          disabled={newJiraIssueSubmitting}
                          label={field.name}
                        />
                      ) : null
                    ) : (
                      <JiraIssueCreateField
                        field={field}
                        value={fieldValue}
                        onChange={setFieldValue}
                        labelId={fieldLabelId}
                        disabled={newJiraIssueSubmitting}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          ) : null}
          <p className="text-[10px] text-muted-foreground">
            {t('auto.components.TaskPage.shortcutToSubmit', '{{shortcut}} to submit.', {
              shortcut: submitShortcutLabel
            })}
          </p>
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setNewJiraIssueOpen(false)}
            disabled={newJiraIssueSubmitting}
          >
            {t('auto.components.TaskPage.ff69a30681', 'Cancel')}
          </Button>
          <Button
            onClick={() => void handleCreateNewJiraIssue()}
            disabled={
              !newJiraIssueTargetProject ||
              !newJiraIssueTargetType ||
              !newJiraIssueTitle.trim() ||
              hasMissingJiraCreateField ||
              jiraCreateFieldsLoading ||
              newJiraIssueSubmitting
            }
          >
            {newJiraIssueSubmitting ? (
              <>
                <LoaderCircle className="size-4 animate-spin" />
                {t('auto.components.TaskPage.8ff6fdc368', 'Creating…')}
              </>
            ) : (
              <>
                {jiraCreateFieldsLoading && visibleJiraCreateFields.length > 0 ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : null}
                {t('auto.components.TaskPage.e15ba2d2eb', 'Create issue')}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
