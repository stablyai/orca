import { useId } from 'react'
import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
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
import { ChevronDown, Check, LoaderCircle } from 'lucide-react'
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
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem
} from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import {
  getJiraCreateAllowedValueLabel,
  isJiraScalarUserCreateField
} from '@/components/task-page/jira/creation/task-page-jira-create-fields'
import { TaskPageJiraIssueAssigneeField } from './IssueAssigneeField'
import { TaskPageJiraIssueUserField } from './IssueUserField'
export function TaskPageJiraIssueDialog({
  model
}: {
  model: TaskPageComposerActionsModel
}): React.JSX.Element | null {
  const t = useTranslate()
  const issueTypeLabelId = useId()
  const descriptionFieldId = useId()
  const customFieldIdPrefix = useId()
  const {
    submitShortcutLabel,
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
    availableJiraIssueTypes,
    jiraIssueTypesLoading,
    jiraCreateFieldsLoading,
    jiraCreateFields,
    jiraCreateFieldsError,
    newJiraIssueCustomFieldValues,
    setNewJiraIssueCustomFieldValues,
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
    handleNewJiraIssueProjectTriggerKeyDown,
    handleCreateNewJiraIssue
  } = model
  const descriptionField = jiraCreateFields.find((field) => field.isDescription)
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
              <Select
                value={newJiraIssueTypeId ?? newJiraIssueTargetType?.id ?? undefined}
                onValueChange={(v) => setNewJiraIssueTypeId(v)}
                disabled={
                  newJiraIssueSubmitting ||
                  jiraIssueTypesLoading ||
                  availableJiraIssueTypes.length === 0
                }
              >
                <SelectTrigger aria-labelledby={issueTypeLabelId}>
                  <SelectValue
                    placeholder={
                      jiraIssueTypesLoading
                        ? t('auto.components.TaskPage.7d63e2626e', 'Loading...')
                        : t('auto.components.TaskPage.ae592fee62', 'Issue type')
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {availableJiraIssueTypes.map((issueType) => (
                    <SelectItem key={issueType.id} value={issueType.id}>
                      {issueType.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <TaskPageJiraIssueTitleField model={model} />
          <div className="flex flex-col gap-1">
            <label
              htmlFor={descriptionFieldId}
              className="text-[11px] font-medium text-muted-foreground"
            >
              {descriptionField?.required
                ? `${descriptionField.name} *`
                : t('auto.components.TaskPage.f161bf9ede', 'Description (optional)')}
            </label>
            <textarea
              id={descriptionFieldId}
              value={newJiraIssueBody}
              aria-required={descriptionField?.required || undefined}
              onChange={(e) => setNewJiraIssueBody(e.target.value)}
              placeholder={t('auto.components.TaskPage.34d97ca682', "What's going on?")}
              rows={6}
              disabled={newJiraIssueSubmitting}
              className="w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 resize-none max-h-60 overflow-y-auto scrollbar-sleek"
            />
          </div>
          <TaskPageJiraIssueAssigneeField model={model} />
          {jiraCreateFieldsLoading ? (
            <div className="flex items-center gap-2 rounded-md border border-border/50 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" />
              {t('auto.components.TaskPage.cbcdcbe244', 'Loading required Jira fields…')}
            </div>
          ) : null}
          {jiraCreateFieldsError ? (
            <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {jiraCreateFieldsError}
            </p>
          ) : null}
          {visibleJiraCreateFields.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {visibleJiraCreateFields.map((field) => {
                const fieldValue = newJiraIssueCustomFieldValues[field.key] ?? ''
                const fieldLabelId = `${customFieldIdPrefix}-${field.key}`
                return (
                  <div key={field.key} className="flex min-w-0 flex-col gap-1">
                    <label
                      id={fieldLabelId}
                      className="text-[11px] font-medium text-muted-foreground"
                    >
                      {field.name}
                    </label>
                    {isJiraScalarUserCreateField(field) && !field.allowedValues?.length ? (
                      model.jiraTaskSourceContext ? (
                        <TaskPageJiraIssueUserField
                          key={JSON.stringify([
                            model.providerRuntimeContextKey,
                            newJiraIssueTargetProjectSelectionKey,
                            newJiraIssueTargetType?.id
                          ])}
                          providerSettings={model.jiraTaskSourceContext}
                          siteId={newJiraIssueTargetProject?.siteId}
                          value={fieldValue}
                          onChange={(id) =>
                            setNewJiraIssueCustomFieldValues((prev) => ({
                              ...prev,
                              [field.key]: id
                            }))
                          }
                          disabled={newJiraIssueSubmitting}
                          label={field.name}
                        />
                      ) : null
                    ) : field.allowedValues?.length && field.schema?.type !== 'array' ? (
                      <Select
                        value={fieldValue}
                        onValueChange={(value) =>
                          setNewJiraIssueCustomFieldValues((prev) => ({
                            ...prev,
                            [field.key]: value
                          }))
                        }
                        disabled={newJiraIssueSubmitting}
                      >
                        <SelectTrigger aria-labelledby={fieldLabelId}>
                          <SelectValue
                            placeholder={t(
                              'auto.components.TaskPage.1f0fce91e3',
                              'Select {{value0}}',
                              {
                                value0: field.name
                              }
                            )}
                          />
                        </SelectTrigger>
                        <SelectContent>
                          {field.allowedValues.map((value) => {
                            const optionValue = value.id ?? value.value ?? value.name ?? ''
                            return optionValue ? (
                              <SelectItem key={optionValue} value={optionValue}>
                                {getJiraCreateAllowedValueLabel(value)}
                              </SelectItem>
                            ) : null
                          })}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Input
                        aria-labelledby={fieldLabelId}
                        value={fieldValue}
                        onChange={(event) =>
                          setNewJiraIssueCustomFieldValues((prev) => ({
                            ...prev,
                            [field.key]: event.target.value
                          }))
                        }
                        type={field.schema?.type === 'number' ? 'number' : 'text'}
                        placeholder={
                          field.schema?.type === 'array'
                            ? t('auto.components.TaskPage.56cdb413a2', 'Comma-separated values')
                            : t('auto.components.TaskPage.919a20dd5b', 'Enter {{value0}}', {
                                value0: field.name
                              })
                        }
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
              t('auto.components.TaskPage.e15ba2d2eb', 'Create issue')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
