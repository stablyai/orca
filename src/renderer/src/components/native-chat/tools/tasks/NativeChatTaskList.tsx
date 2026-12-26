import {
  Circle,
  CircleCheck,
  CircleDot,
  CircleMinus,
  CircleX,
  ChevronRight,
  ListChecks,
  X
} from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useNativeChatDisclosure } from '../../messages/disclosure/native-chat-disclosure-store'
import { NATIVE_CHAT_TIMELINE_RIGHT_REVEAL_CLASS } from '../../messages/events/native-chat-timeline-row'
import {
  diffNativeChatTaskLists,
  nativeChatCompletedTaskCount,
  nativeChatTaskChangeWords,
  nativeChatTaskLabel,
  occurrenceKeyed,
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

type RenderTaskLabel = (text: string) => ReactNode

function TaskRow({
  task,
  label,
  renderLabel
}: {
  task: NativeChatTask
  label?: string
  renderLabel?: RenderTaskLabel
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = TASK_ICONS[task.status]
  const text = label ?? nativeChatTaskLabel(task)
  return (
    <li
      className={cn(
        'flex items-start gap-1.5',
        task.status === 'in_progress' && 'font-medium text-chat-foreground-strong'
      )}
    >
      <Icon
        aria-hidden
        className={cn('mt-0.5 size-3.5 shrink-0', task.status === 'failed' && 'text-destructive')}
      />
      <span className="sr-only">{statusLabel(task, t)}: </span>
      {renderLabel ? (
        <div className="min-w-0 flex-1">{renderLabel(text)}</div>
      ) : (
        <span
          className={cn(
            'min-w-0 whitespace-pre-wrap break-words',
            !label && (task.status === 'completed' || task.status === 'skipped') && 'line-through'
          )}
        >
          {text}
        </span>
      )}
    </li>
  )
}

/** `renderLabel` draws each step's text, for checklists whose steps are markdown. */
export function NativeChatChecklist({
  list,
  renderLabel
}: {
  list: TaskList
  renderLabel?: RenderTaskLabel
}): React.JSX.Element {
  const t = useTranslate()
  return list.tasks.length === 0 ? (
    <p className="text-xs">{t('components.native-chat.taskList.empty', 'No tasks')}</p>
  ) : (
    <ul aria-label={t('components.native-chat.taskList.title', 'Tasks')} className="space-y-1 py-1">
      {occurrenceKeyed(list.tasks, (task) => task.content).map(([task, key]) => (
        <TaskRow key={key} task={task} renderLabel={renderLabel} />
      ))}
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
  disclosureKey,
  onDismiss
}: {
  list: TaskList
  previous?: TaskList
  presentation?: 'inline' | 'composer'
  /** Identity the full list's open state is remembered under while its row is unmounted. */
  disclosureKey?: string
  /** Hides this snapshot from the composer tray; the inline history keeps it. */
  onDismiss?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const fullList = useNativeChatDisclosure(disclosureKey, false)
  const completed = nativeChatCompletedTaskCount(list)
  if (presentation === 'composer') {
    const dismissLabel = t('components.native-chat.notices.dismiss', 'Dismiss')
    return (
      <div
        data-composer-tray-row=""
        className="transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none"
      >
        <Collapsible>
          <div className="flex items-center">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="group group/timeline-row flex min-w-0 flex-1 items-center gap-1.5 px-3 py-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <ListChecks aria-hidden className="size-4 shrink-0" />
                <span className="flex-1 font-medium">
                  {t('components.native-chat.taskList.title', 'Tasks')}
                </span>
                <span
                  className="tabular-nums"
                  aria-label={taskProgressLabel(completed, list.tasks.length, t)}
                >
                  {completed}/{list.tasks.length}
                </span>
                <ChevronRight
                  aria-hidden
                  className={cn(
                    'size-3.5 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none',
                    NATIVE_CHAT_TIMELINE_RIGHT_REVEAL_CLASS
                  )}
                />
              </button>
            </CollapsibleTrigger>
            {onDismiss ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="mr-1.5 shrink-0"
                aria-label={dismissLabel}
                title={dismissLabel}
                onClick={onDismiss}
              >
                <X />
              </Button>
            ) : null}
          </div>
          <CollapsibleContent animation="height">
            <div className="max-h-40 overflow-y-auto px-3 pb-2 text-xs text-muted-foreground scrollbar-sleek">
              <NativeChatChecklist list={list} />
              {list.explanation ? (
                <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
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
              <NativeChatChecklist list={list} />
            </CollapsibleContent>
          </Collapsible>
        </>
      ) : (
        <NativeChatChecklist list={list} />
      )}
      {list.explanation ? (
        <p className="whitespace-pre-wrap break-words text-xs text-chat-foreground-faint">
          {list.explanation}
        </p>
      ) : null}
    </div>
  )
}
