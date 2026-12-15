import {
  Circle,
  CircleCheck,
  CircleDot,
  CircleMinus,
  CircleX,
  ChevronRight,
  ListChecks
} from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import {
  diffNativeChatTaskLists,
  nativeChatCompletedTaskCount,
  nativeChatTaskChangeWords,
  nativeChatTaskLabel,
  type NativeChatTask,
  type NativeChatTaskChange,
  type NativeChatTaskList as TaskList
} from '../../../../../../shared/native-chat/input/task-lists/native-chat-task-list'

function statusLabel(task: NativeChatTask, t: Translate = translate): string {
  if (task.status === 'completed') {
    return t('components.native-chat.taskList.completed', 'Completed')
  }
  if (task.status === 'in_progress') {
    return t('components.native-chat.taskList.inProgress', 'In progress')
  }
  if (task.status === 'skipped') {
    return t('components.native-chat.taskList.skipped', 'Skipped')
  }
  if (task.status === 'failed') {
    return t('components.native-chat.taskList.failed', 'Failed')
  }
  return t('components.native-chat.taskList.pending', 'Pending')
}

function changeLabel(change: NativeChatTaskChange, t: Translate = translate): string {
  const { key, task } = nativeChatTaskChangeWords(change)
  switch (key) {
    case 'added':
      return t('components.native-chat.taskList.added', 'Added {{task}}', { task })
    case 'removed':
      return t('components.native-chat.taskList.removed', 'Removed {{task}}', { task })
    case 'started':
      return t('components.native-chat.taskList.started', 'Started {{task}}', { task })
    case 'finished':
      return t('components.native-chat.taskList.finished', 'Completed {{task}}', { task })
    case 'skippedTask':
      return t('components.native-chat.taskList.skippedTask', 'Skipped {{task}}', { task })
    case 'failedTask':
      return t('components.native-chat.taskList.failedTask', 'Failed {{task}}', { task })
    case 'reset':
      return t('components.native-chat.taskList.reset', 'Marked pending: {{task}}', {
        task
      })
    case 'updated':
      return t('components.native-chat.taskList.updated', 'Updated {{task}}', { task })
  }
}

const TASK_ICONS = {
  completed: CircleCheck,
  in_progress: CircleDot,
  skipped: CircleMinus,
  failed: CircleX,
  pending: Circle
} as const

function TaskRow({
  task,
  label,
  composer = false
}: {
  task: NativeChatTask
  label?: string
  composer?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = TASK_ICONS[task.status]
  const isDone = !label && task.status === 'completed'
  const isSkipped = !label && task.status === 'skipped'
  const isActive = task.status === 'in_progress'
  const isFailed = task.status === 'failed'
  return (
    <li
      className={cn(
        'flex items-start',
        composer ? '-mx-2 gap-2 rounded-md px-2 py-1 text-sm leading-[1.45]' : 'gap-1.5',
        isActive && 'font-medium text-chat-foreground-strong',
        composer && isActive && 'bg-foreground/[0.05]'
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          'mt-0.5 size-3.5 shrink-0',
          isFailed && 'text-destructive',
          composer && isDone && 'text-status-success',
          composer && isSkipped && 'text-muted-foreground/70'
        )}
      />
      <span className="sr-only">{statusLabel(task, t)}: </span>
      <span
        className={cn(
          'min-w-0 whitespace-pre-wrap break-words',
          (isDone || isSkipped) && 'line-through',
          composer && isDone && 'text-muted-foreground/70',
          composer && isSkipped && 'text-muted-foreground/75',
          composer && isFailed && 'text-destructive'
        )}
      >
        {label ?? nativeChatTaskLabel(task)}
      </span>
    </li>
  )
}

function Checklist({
  list,
  composer = false
}: {
  list: TaskList
  composer?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (list.tasks.length === 0) {
    return (
      <p className={cn('text-xs', composer && 'py-1 leading-[1.45]')}>
        {t('components.native-chat.taskList.empty', 'No tasks')}
      </p>
    )
  }
  const seen = new Map<string, number>()
  return (
    <ul
      aria-label={t('components.native-chat.taskList.title', 'Tasks')}
      className={cn('space-y-1', composer ? 'pt-0.5' : 'py-1')}
    >
      {list.tasks.map((task) => {
        const occurrence = seen.get(task.content) ?? 0
        seen.set(task.content, occurrence + 1)
        return <TaskRow key={`${task.content}:${occurrence}`} task={task} composer={composer} />
      })}
    </ul>
  )
}

function taskProgressLabel(completed: number, total: number, t: Translate = translate): string {
  return t(
    'components.native-chat.taskList.progress',
    '{{completed}} of {{count}} tasks completed',
    { completed, count: total, defaultValue_one: '{{completed}} of {{count}} task completed' }
  )
}

export function NativeChatTaskList({
  list,
  previous,
  presentation = 'inline',
  disclosureKey
}: {
  list: TaskList
  previous?: TaskList
  presentation?: 'inline' | 'composer'
  /** Identity the full list's open state is remembered under while its row is unmounted. */
  disclosureKey?: string
}): React.JSX.Element {
  const t = useTranslate()
  const fullList = useNativeChatDisclosure(disclosureKey, false)
  const completed = nativeChatCompletedTaskCount(list)
  if (presentation === 'composer') {
    const activeTask = list.tasks.find((task) => task.status === 'in_progress')
    const allDone = list.tasks.length > 0 && completed === list.tasks.length
    const tasksTitle = t('components.native-chat.taskList.title', 'Tasks')
    return (
      <div
        data-composer-tray-row=""
        className="transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none"
      >
        <Collapsible>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="group flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <ListChecks aria-hidden className="size-3.5 shrink-0" />
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="shrink-0 font-medium text-chat-foreground-strong group-hover:text-accent-foreground">
                  {tasksTitle}
                </span>
                {activeTask ? (
                  <span className="min-w-0 truncate font-normal text-muted-foreground group-hover:text-accent-foreground/80 group-data-[state=open]:hidden">
                    · {nativeChatTaskLabel(activeTask)}
                  </span>
                ) : null}
              </span>
              <span
                className={cn(
                  'shrink-0 tabular-nums',
                  allDone && 'font-medium text-status-success'
                )}
                aria-label={taskProgressLabel(completed, list.tasks.length, t)}
              >
                {completed}/{list.tasks.length}
              </span>
              <ChevronRight
                aria-hidden
                className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
              />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent animation="height">
            <div
              role="region"
              tabIndex={0}
              aria-label={tasksTitle}
              className="max-h-48 overflow-y-auto px-3.5 pb-2.5 text-muted-foreground scrollbar-sleek focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <Checklist list={list} composer />
              {list.explanation ? (
                <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-[1.45] text-muted-foreground">
                  {list.explanation}
                </p>
              ) : null}
            </div>
          </CollapsibleContent>
        </Collapsible>
      </div>
    )
  }
  const changes = previous ? diffNativeChatTaskLists(previous, list) : null
  return (
    <div className="space-y-1 py-1 text-sm text-chat-foreground-faint">
      <div className="flex items-center gap-1.5 text-xs text-chat-foreground-faint">
        <ListChecks aria-hidden className="size-4 shrink-0" />
        <span className="font-medium">{t('components.native-chat.taskList.title', 'Tasks')}</span>
        <span
          className="tabular-nums"
          aria-label={taskProgressLabel(completed, list.tasks.length, t)}
        >
          {completed}/{list.tasks.length}
        </span>
      </div>
      {changes ? (
        <>
          {changes.length > 0 ? (
            <ul className="space-y-1 py-1">
              {changes.map((change, index) => (
                <TaskRow
                  key={`${change.kind}:${index}`}
                  task={change.task}
                  label={changeLabel(change, t)}
                />
              ))}
            </ul>
          ) : (
            <p className="text-xs text-chat-foreground-faint">
              {t('components.native-chat.taskList.unchanged', 'Tasks unchanged')}
            </p>
          )}
          <Collapsible open={fullList.open} onOpenChange={fullList.setOpen}>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="group flex items-center gap-1 rounded py-0.5 text-xs text-chat-foreground-faint hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t('components.native-chat.taskList.showAll', 'Full task list')}
                <ChevronRight
                  aria-hidden
                  className="size-3.5 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
                />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent animation="height">
              <Checklist list={list} />
            </CollapsibleContent>
          </Collapsible>
        </>
      ) : (
        <Checklist list={list} />
      )}
      {list.explanation ? (
        <p className="whitespace-pre-wrap break-words text-xs text-chat-foreground-faint">
          {list.explanation}
        </p>
      ) : null}
    </div>
  )
}
