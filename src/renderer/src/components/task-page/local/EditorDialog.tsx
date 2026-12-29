import { useState } from 'react'
import { LOCAL_TASK_STATUSES, isLocalTaskStatus } from '#shared/work-items/local-task'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import type { TaskPageGroups } from '../task-page-groups'
import { localTaskStatusLabel } from './local-task-status-labels'

type Props = { groups: Pick<TaskPageGroups, 'localTasks'> }

export function TaskPageLocalTaskDialog({ groups }: Props): React.JSX.Element {
  const { localTaskEditor, closeLocalTaskEditor } = groups.localTasks
  const [saving, setSaving] = useState(false)
  return (
    <Dialog
      open={localTaskEditor.open}
      onOpenChange={(open) => {
        if (!open && !saving) {
          closeLocalTaskEditor()
        }
      }}
    >
      <DialogContent size="form" busy={saving}>
        <LocalTaskForm groups={groups} saving={saving} setSaving={setSaving} />
      </DialogContent>
    </Dialog>
  )
}

/** Mounted per opening, so its fields start from the task being edited. */
function LocalTaskForm({
  groups,
  saving,
  setSaving
}: Props & { saving: boolean; setSaving: (saving: boolean) => void }): React.JSX.Element {
  const t = useTranslate()
  const {
    localTaskEditor,
    localTaskEditorProjectGone,
    localTaskProject,
    closeLocalTaskEditor,
    createTask,
    updateTask
  } = groups.localTasks
  const [task] = useState(localTaskEditor.task)
  const [projectName] = useState(localTaskProject?.displayName)
  const [title, setTitle] = useState(task?.title ?? '')
  const [description, setDescription] = useState(task?.description ?? '')
  const [status, setStatus] = useState(task?.status ?? 'todo')
  const [error, setError] = useState<'project-gone' | 'missing' | 'failed' | null>(null)
  const titleField = useRequiredField(title)

  const submit = async (): Promise<void> => {
    if (saving || !titleField.validate()) {
      return
    }
    if (localTaskEditorProjectGone) {
      setError('project-gone')
      return
    }
    setSaving(true)
    setError(null)
    const result = task
      ? await updateTask(task.id, { title, description, status })
      : await createTask({ title, description })
    setSaving(false)
    if (result === 'saved') {
      closeLocalTaskEditor()
      return
    }
    setError(result)
  }
  const errorText = {
    'project-gone': localTaskEditorProjectGone
      ? t(
          'auto.components.TaskPage.localProjectGone',
          'This project is no longer available. The task was not saved.'
        )
      : null,
    missing: t('auto.components.TaskPage.localTaskMissing', 'This task no longer exists.'),
    failed: t('auto.components.TaskPage.localSaveFailed', 'Couldn’t save the task. Try again.')
  }
  const shownError = error ? errorText[error] : null

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
      onKeyDown={(event) => {
        if (isScreenSubmitShortcut(event)) {
          event.preventDefault()
          void submit()
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {task
            ? t('auto.components.TaskPage.localEditTitle', 'Edit local task')
            : t('auto.components.TaskPage.localNewTask', 'New local task')}
        </DialogTitle>
        <DialogDescription>{projectName}</DialogDescription>
      </DialogHeader>
      <div className="space-y-1.5">
        <Label htmlFor="local-task-title" variant="dialog-field">
          {t('auto.components.TaskPage.localTitleLabel', 'Title')}
        </Label>
        <Input
          id="local-task-title"
          autoFocus
          value={title}
          disabled={saving}
          onChange={(event) => setTitle(event.target.value)}
          {...titleField.props}
        />
        {titleField.hint}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="local-task-description" variant="dialog-field">
          {t('auto.components.TaskPage.localDescriptionLabel', 'Description')}
        </Label>
        <Textarea
          id="local-task-description"
          value={description}
          disabled={saving}
          rows={4}
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      {task ? (
        <div className="space-y-1.5">
          <Label htmlFor="local-task-status" variant="dialog-field">
            {t('auto.components.TaskPage.154b0fa623', 'Status')}
          </Label>
          <Select
            value={status}
            disabled={saving}
            onValueChange={(next) => {
              if (isLocalTaskStatus(next)) {
                setStatus(next)
              }
            }}
          >
            <SelectTrigger id="local-task-status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LOCAL_TASK_STATUSES.map((option) => (
                <SelectItem key={option} value={option}>
                  {localTaskStatusLabel(option, t)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {shownError ? <DialogError>{shownError}</DialogError> : null}
      <DialogFooter>
        <DialogCancel variant="ghost" />
        <Button type="submit" size="sm" disabled={saving}>
          {task
            ? t('common.save', 'Save')
            : t('auto.components.TaskPage.localCreate', 'Create task')}
        </Button>
      </DialogFooter>
    </form>
  )
}
