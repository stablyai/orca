import { LoaderCircle, Plus } from 'lucide-react'
import { toast } from 'sonner'
import {
  LOCAL_TASK_STATUSES,
  type LocalTask,
  type LocalTaskStatus
} from '../../../../../shared/work-items/local-task'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import type { TaskPageGroups } from '../task-page-groups'
import { localTaskStatusLabel } from './local-task-status-labels'
import { openLocalTaskWorkspaceComposer } from './local-task-workspace'
import { LocalTaskCard } from './TaskCard'

function BoardMessage({
  title,
  description,
  action
}: {
  title: string
  description: string
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <p className="text-base font-medium text-foreground">{title}</p>
      <p className="mt-2 max-w-sm text-sm text-muted-foreground">{description}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </div>
  )
}

export function TaskPageLocalBoard({
  groups
}: {
  groups: Pick<TaskPageGroups, 'localTasks'>
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const {
    localTasks,
    localTasksUnreadable,
    localTaskProject,
    reloadLocalTasks,
    openLocalTaskEditor,
    moveTask,
    deleteTask
  } = groups.localTasks

  const handleMove = async (task: LocalTask, status: LocalTaskStatus): Promise<void> => {
    if ((await moveTask(task, status)) !== 'saved') {
      toast.error(t('auto.components.TaskPage.localMoveFailed', 'Couldn’t move the task.'))
    }
  }
  const handleDelete = async (task: LocalTask): Promise<void> => {
    const confirmed = await confirm({
      title: t('auto.components.TaskPage.localDeleteTitle', 'Delete this task?'),
      description: t(
        'auto.components.TaskPage.localDeleteBody',
        '“{{title}}” will be permanently deleted. Workspaces started from it stay.',
        { title: task.title }
      ),
      confirmLabel: t('auto.components.TaskPage.localDelete', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (confirmed && (await deleteTask(task.id)) === 'failed') {
      toast.error(t('auto.components.TaskPage.localDeleteFailed', 'Couldn’t delete the task.'))
    }
  }

  if (!localTaskProject) {
    return (
      <BoardMessage
        title={t('auto.components.TaskPage.localNoProject', 'No projects yet')}
        description={t(
          'auto.components.TaskPage.localNoProjectDescription',
          'Add a project to Orca to keep local tasks for it.'
        )}
      />
    )
  }
  if (localTasksUnreadable) {
    return (
      <BoardMessage
        title={t('auto.components.TaskPage.localUnreadable', 'Couldn’t read local tasks')}
        description={t(
          'auto.components.TaskPage.localUnreadableDescription',
          'The saved tasks for this project were left unchanged.'
        )}
        action={
          <Button type="button" size="sm" variant="outline" onClick={reloadLocalTasks}>
            {t('auto.components.TaskPage.localRetry', 'Retry')}
          </Button>
        }
      />
    )
  }
  if (!localTasks) {
    return (
      <div className="flex items-center justify-center py-14">
        <LoaderCircle className="size-5 animate-spin text-muted-foreground" />
      </div>
    )
  }
  if (localTasks.length === 0) {
    return (
      <BoardMessage
        title={t('auto.components.TaskPage.localEmpty', 'No local tasks yet')}
        description={t(
          'auto.components.TaskPage.localEmptyDescription',
          'Tasks for {{project}} are saved on this computer. No account needed.',
          { project: localTaskProject.displayName }
        )}
        action={
          <Button type="button" size="sm" onClick={() => openLocalTaskEditor(null)}>
            <Plus className="size-3.5" aria-hidden />
            {t('auto.components.TaskPage.localNewTask', 'New local task')}
          </Button>
        }
      />
    )
  }

  return (
    <RailPageScroll className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
      <div className="grid min-w-0 gap-3 p-3 md:grid-cols-3">
        {LOCAL_TASK_STATUSES.map((status) => {
          const columnTasks = localTasks.filter((task) => task.status === status)
          const label = localTaskStatusLabel(status, t)
          return (
            <section
              key={status}
              aria-label={label}
              data-local-task-column={status}
              className="min-w-0 rounded-md border border-border/50 bg-muted/20"
            >
              <div className="flex h-9 items-center justify-between border-b border-border/50 px-3">
                <span className="truncate text-xs font-medium text-foreground">{label}</span>
                <span className="text-2xs text-muted-foreground">{columnTasks.length}</span>
              </div>
              <div className="space-y-2 p-2">
                {columnTasks.map((task) => (
                  <LocalTaskCard
                    key={task.id}
                    task={task}
                    onEdit={() => openLocalTaskEditor(task)}
                    onMove={(next) => void handleMove(task, next)}
                    onDelete={() => void handleDelete(task)}
                    onStartWorkspace={() => openLocalTaskWorkspaceComposer(task, localTaskProject)}
                  />
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </RailPageScroll>
  )
}
