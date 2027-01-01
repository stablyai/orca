import type { TaskPageGroups } from '../../task-page-groups'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useTranslate } from '@/i18n/use-translate'
import { linearLabelCountLabel, linearMemberCountLabel } from './linear-attribute-count-labels'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { LinearPriorityIcon } from '@/components/task-page/linear/issues/linear-priority-icon'
import { getLinearPriorityLabel } from '@/components/task-page/task-page-localized-options'
import { UserRound, Users, Tag } from 'lucide-react'
import { LinearAttributeLoadFailure } from './LinearAttributeLoadFailure'
import {
  LinearProjectDateField,
  LinearProjectFieldOption,
  LinearProjectFieldOptions,
  LinearProjectFieldTrigger,
  LinearProjectMemberLabel
} from './LinearProjectFieldPicker'
export function TaskPageLinearProjectFields({
  groups
}: {
  groups: Pick<TaskPageGroups, 'taskPage' | 'newLinearProject' | 'linearProjectActions'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const { submitShortcutLabel } = groups.taskPage
  const {
    newLinearProjectName,
    setNewLinearProjectName,
    newLinearProjectDescription,
    setNewLinearProjectDescription,
    newLinearProjectContent,
    setNewLinearProjectContent,
    newLinearProjectLeadId,
    setNewLinearProjectLeadId,
    newLinearProjectMemberIds,
    setNewLinearProjectMemberIds,
    newLinearProjectLabelIds,
    setNewLinearProjectLabelIds,
    newLinearProjectPriority,
    setNewLinearProjectPriority,
    newLinearProjectStartDate,
    setNewLinearProjectStartDate,
    newLinearProjectTargetDate,
    setNewLinearProjectTargetDate,
    newLinearProjectSubmitting,
    newLinearProjectMembers,
    newLinearProjectLabels
  } = groups.newLinearProject
  const { handleCreateNewLinearProject } = groups.linearProjectActions
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5 scrollbar-sleek">
      <ImeInput
        autoFocus
        value={newLinearProjectName}
        onChange={(event) => setNewLinearProjectName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            // The dialog submits on Ctrl/Cmd+Enter, which this Enter can be.
            event.stopPropagation()
            void handleCreateNewLinearProject()
          }
        }}
        placeholder={t('auto.components.TaskPage.ecbcc83140', 'Project name')}
        disabled={newLinearProjectSubmitting}
        className="w-full border-none bg-transparent p-0 text-xl font-semibold text-foreground outline-none placeholder:text-muted-foreground focus:outline-none focus:ring-0 focus-visible:ring-0"
      />

      <input
        value={newLinearProjectDescription}
        onChange={(event) => setNewLinearProjectDescription(event.target.value)}
        placeholder={t('auto.components.TaskPage.579f98afcd', 'Add a short summary...')}
        disabled={newLinearProjectSubmitting}
        className="w-full border-none bg-transparent p-0 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:outline-none focus:ring-0 focus-visible:ring-0"
      />

      <div className="flex flex-wrap items-center gap-2">
        <Popover>
          <LinearProjectFieldTrigger disabled={newLinearProjectSubmitting}>
            <LinearPriorityIcon priority={newLinearProjectPriority} className="size-3.5" />
            <span>{getLinearPriorityLabel(newLinearProjectPriority)}</span>
          </LinearProjectFieldTrigger>
          <PopoverContent align="start" className="w-48 p-1">
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t('auto.components.TaskPage.c8d5bec5f7', 'Priority')}
            </div>
            {[0, 1, 2, 3, 4].map((priority) => (
              <LinearProjectFieldOption
                key={priority}
                selected={newLinearProjectPriority === priority}
                onSelect={() => setNewLinearProjectPriority(priority)}
                closeOnSelect
                labelClassName="flex items-center gap-2"
                checkClassName="size-3 text-foreground"
              >
                <LinearPriorityIcon priority={priority} className="size-3.5" />
                {getLinearPriorityLabel(priority)}
              </LinearProjectFieldOption>
            ))}
          </PopoverContent>
        </Popover>

        <Popover>
          <LinearProjectFieldTrigger disabled={newLinearProjectSubmitting}>
            <UserRound className="size-3.5 text-muted-foreground opacity-70 forced-colors:opacity-100" />
            <span className="max-w-[120px] truncate">
              {newLinearProjectMembers.data.find((member) => member.id === newLinearProjectLeadId)
                ?.displayName ?? t('auto.components.TaskPage.34da8ac06c', 'Lead')}
            </span>
          </LinearProjectFieldTrigger>
          <LinearProjectFieldOptions
            title={t('auto.components.TaskPage.34da8ac06c', 'Lead')}
            loading={newLinearProjectMembers.loading}
          >
            <LinearProjectFieldOption
              selected={newLinearProjectLeadId === null}
              onSelect={() => setNewLinearProjectLeadId(null)}
              closeOnSelect
              labelClassName="flex items-center gap-2"
              checkClassName="size-3"
            >
              <UserRound className="size-3.5 text-muted-foreground opacity-50 forced-colors:opacity-100" />
              {t('auto.components.TaskPage.cfaadb6b22', 'No lead')}
            </LinearProjectFieldOption>
            {newLinearProjectMembers.error && newLinearProjectMembers.data.length === 0 && (
              <LinearAttributeLoadFailure />
            )}
            {newLinearProjectMembers.data.map((member) => (
              <LinearProjectFieldOption
                key={member.id}
                selected={newLinearProjectLeadId === member.id}
                onSelect={() => setNewLinearProjectLeadId(member.id)}
                closeOnSelect
              >
                <LinearProjectMemberLabel member={member} />
              </LinearProjectFieldOption>
            ))}
          </LinearProjectFieldOptions>
        </Popover>

        <Popover>
          <LinearProjectFieldTrigger disabled={newLinearProjectSubmitting}>
            <Users className="size-3.5 text-muted-foreground/70" />
            <span>
              {newLinearProjectMemberIds.length === 0
                ? t('auto.components.TaskPage.d6cda23ef1', 'Members')
                : linearMemberCountLabel(newLinearProjectMemberIds.length, t)}
            </span>
          </LinearProjectFieldTrigger>
          <LinearProjectFieldOptions
            title={t('auto.components.TaskPage.d6cda23ef1', 'Members')}
            loading={newLinearProjectMembers.loading}
          >
            {newLinearProjectMembers.error && newLinearProjectMembers.data.length === 0 && (
              <LinearAttributeLoadFailure />
            )}
            {newLinearProjectMembers.data.map((member) => {
              const selected = newLinearProjectMemberIds.includes(member.id)
              return (
                <LinearProjectFieldOption
                  key={member.id}
                  selected={selected}
                  onSelect={() =>
                    setNewLinearProjectMemberIds((current) =>
                      selected ? current.filter((id) => id !== member.id) : [...current, member.id]
                    )
                  }
                >
                  <LinearProjectMemberLabel member={member} />
                </LinearProjectFieldOption>
              )
            })}
          </LinearProjectFieldOptions>
        </Popover>

        <Popover>
          <LinearProjectFieldTrigger disabled={newLinearProjectSubmitting}>
            <Tag className="size-3.5 text-muted-foreground opacity-70 forced-colors:opacity-100" />
            <span>
              {newLinearProjectLabelIds.length === 0
                ? t('auto.components.TaskPage.d0ca4aa1d0', 'Labels')
                : linearLabelCountLabel(newLinearProjectLabelIds.length, t)}
            </span>
          </LinearProjectFieldTrigger>
          <LinearProjectFieldOptions
            title={t('auto.components.TaskPage.d0ca4aa1d0', 'Labels')}
            loading={newLinearProjectLabels.loading}
          >
            {newLinearProjectLabels.data.length === 0 ? (
              newLinearProjectLabels.error ? (
                <LinearAttributeLoadFailure />
              ) : (
                <div className="px-2 py-2 text-xs text-muted-foreground">
                  {t('auto.components.TaskPage.af9e877f30', 'No labels')}
                </div>
              )
            ) : (
              newLinearProjectLabels.data.map((label) => {
                const selected = newLinearProjectLabelIds.includes(label.id)
                return (
                  <LinearProjectFieldOption
                    key={label.id}
                    selected={selected}
                    onSelect={() =>
                      setNewLinearProjectLabelIds((current) =>
                        selected ? current.filter((id) => id !== label.id) : [...current, label.id]
                      )
                    }
                  >
                    <span
                      className="size-2 flex-none rounded-full bg-muted-foreground/40"
                      style={
                        label.color
                          ? {
                              backgroundColor: label.color
                            }
                          : undefined
                      }
                    />
                    <span className="truncate">{label.name}</span>
                  </LinearProjectFieldOption>
                )
              })
            )}
          </LinearProjectFieldOptions>
        </Popover>

        <LinearProjectDateField
          label={t('auto.components.TaskPage.7d08e8be0f', 'Start')}
          inputLabel={t('auto.components.TaskPage.09623359b9', 'Start date')}
          value={newLinearProjectStartDate}
          onChange={setNewLinearProjectStartDate}
          disabled={newLinearProjectSubmitting}
        />
        <LinearProjectDateField
          label={t('auto.components.TaskPage.7da41c9225', 'Target')}
          inputLabel={t('auto.components.TaskPage.2ea1c701b6', 'Target date')}
          value={newLinearProjectTargetDate}
          onChange={setNewLinearProjectTargetDate}
          disabled={newLinearProjectSubmitting}
        />
      </div>

      <div className="border-t border-border/40 pt-4">
        <textarea
          value={newLinearProjectContent}
          onChange={(event) => setNewLinearProjectContent(event.target.value)}
          placeholder={t(
            'auto.components.TaskPage.cf72580c04',
            'Write a description, project brief, or collect ideas...'
          )}
          rows={8}
          disabled={newLinearProjectSubmitting}
          className="max-h-72 min-h-40 w-full min-w-0 resize-none overflow-y-auto border-none bg-transparent p-0 text-sm text-foreground outline-none placeholder:text-muted-foreground scrollbar-sleek focus:outline-none focus:ring-0 focus-visible:ring-0"
        />
      </div>
      <p className="text-[10px] text-muted-foreground">
        {t('auto.components.TaskPage.shortcutToSubmit', '{{shortcut}} to submit.', {
          shortcut: submitShortcutLabel
        })}
      </p>
    </div>
  )
}
