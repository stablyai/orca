import {
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  CircleMinus,
  CircleX,
  ListChecks
} from 'lucide-react-native'
import {
  diffNativeChatTaskLists,
  nativeChatCompletedTaskCount,
  nativeChatTaskChangeWords,
  nativeChatTaskLabel,
  type NativeChatTask,
  type NativeChatTaskList as TaskList
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import { nativeChatTaskListCopy } from './native-chat-task-list-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileNativeChatOpenedDetail } from '../../visual/mobile-native-chat-opened-detail'
import { toolType } from '../../transcript/tool-results/mobile-native-chat-tool-styles'
import { useMobileNativeChatDisclosure } from '../../transcript/viewport/mobile-native-chat-disclosure-store'
import { ICON_STROKE } from '../../../../ui/icon'
import { cn, Pressable, Text as CssText, View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'

// The transcript scales its lines with the chat's own text size, so sizes are runtime values.
const META_CLASS = 'text-muted-foreground tabular-nums'

/** Content plus occurrence is the only identity the providers give these entries. */
function occurrenceKeyed<T>(items: readonly T[], content: (item: T) => string): [T, string][] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const signature = content(item)
    const occurrence = seen.get(signature) ?? 0
    seen.set(signature, occurrence + 1)
    return [item, `${signature}:${occurrence}`]
  })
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
  fontScale
}: {
  task: NativeChatTask
  label?: string
  fontScale: number
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const copy = nativeChatTaskListCopy(t)
  const statusWord = {
    completed: copy.completed,
    in_progress: copy.inProgress,
    pending: copy.pending,
    skipped: copy.skipped,
    failed: copy.failed
  }
  const StatusIcon = TASK_ICONS[task.status]
  const active = task.status === 'in_progress'
  const iconColor =
    task.status === 'failed'
      ? colors.dangerText
      : active
        ? colors.foreground
        : colors.mutedForeground
  return (
    <View
      className="flex-row items-start gap-1.5"
      accessibilityLabel={t('chat.taskList.taskStatus', '{{status}}: {{task}}', {
        status: statusWord[task.status],
        task: label ?? nativeChatTaskLabel(task)
      })}
    >
      <View className="justify-center" style={{ height: toolType(fontScale).row.lineHeight }}>
        <StatusIcon size={16 * fontScale} color={iconColor} strokeWidth={ICON_STROKE} />
      </View>
      <CssText
        className={cn(
          'shrink',
          active ? 'font-medium text-foreground' : 'text-muted-foreground',
          !label && (task.status === 'completed' || task.status === 'skipped') && 'line-through'
        )}
        style={toolType(fontScale).row}
      >
        {label ?? nativeChatTaskLabel(task)}
      </CssText>
    </View>
  )
}

export function MobileNativeChatChecklist({
  list,
  fontScale
}: {
  list: TaskList
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  return list.tasks.length === 0 ? (
    <CssText className={META_CLASS} style={toolType(fontScale).meta}>
      {nativeChatTaskListCopy(t).empty}
    </CssText>
  ) : (
    <View className="gap-1 py-1">
      {occurrenceKeyed(list.tasks, (task) => task.content).map(([task, key]) => (
        <TaskRow key={key} task={task} fontScale={fontScale} />
      ))}
    </View>
  )
}

function FullList({
  list,
  fontScale,
  disclosureKey
}: {
  list: TaskList
  fontScale: number
  disclosureKey?: string
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useMobileNativeChatDisclosure(disclosureKey, false)
  return (
    <View>
      <Pressable
        className="flex-row items-center gap-1 py-0.5 active:opacity-85"
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <CssText className={META_CLASS} style={toolType(fontScale).meta}>
          {nativeChatTaskListCopy(t).showAll}
        </CssText>
        <View className={open ? 'rotate-90' : undefined}>
          <ChevronRight
            size={16 * fontScale}
            color={colors.mutedForeground}
            strokeWidth={ICON_STROKE}
          />
        </View>
      </Pressable>
      {open ? <OpenedChecklist list={list} fontScale={fontScale} /> : null}
    </View>
  )
}

function OpenedChecklist({ list, fontScale }: { list: TaskList; fontScale: number }) {
  const onLayout = useMobileNativeChatOpenedDetail()
  return (
    <View onLayout={onLayout}>
      <MobileNativeChatChecklist list={list} fontScale={fontScale} />
    </View>
  )
}

export function MobileNativeChatTaskList({
  list,
  previous,
  fontScale,
  disclosureKey
}: {
  list: TaskList
  previous?: TaskList
  fontScale: number
  disclosureKey?: string
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const completed = nativeChatCompletedTaskCount(list)
  const copy = nativeChatTaskListCopy(t, { completed, total: list.tasks.length })
  const changes = previous ? diffNativeChatTaskLists(previous, list) : null
  const type = toolType(fontScale)
  return (
    <View className="gap-1 py-1">
      <View className="flex-row items-center gap-1.5" accessibilityLabel={copy.progress}>
        <ListChecks
          size={16 * fontScale}
          color={colors.mutedForeground}
          strokeWidth={ICON_STROKE}
        />
        <CssText className={cn(META_CLASS, 'font-medium')} style={type.meta}>
          {copy.title}
        </CssText>
        <CssText className={META_CLASS} style={type.meta}>
          {`${completed}/${list.tasks.length}`}
        </CssText>
      </View>
      {changes ? (
        <>
          {changes.length > 0 ? (
            <View className="gap-1 py-1">
              {occurrenceKeyed(changes, (change) => `${change.kind}:${change.task.content}`).map(
                ([change, rowKey]) => {
                  const { key, task } = nativeChatTaskChangeWords(change)
                  return (
                    <TaskRow
                      key={rowKey}
                      task={change.task}
                      label={nativeChatTaskListCopy(t, { task })[key]}
                      fontScale={fontScale}
                    />
                  )
                }
              )}
            </View>
          ) : (
            <CssText className={META_CLASS} style={type.meta}>
              {copy.unchanged}
            </CssText>
          )}
          <FullList list={list} fontScale={fontScale} disclosureKey={disclosureKey} />
        </>
      ) : (
        <MobileNativeChatChecklist list={list} fontScale={fontScale} />
      )}
      {list.explanation ? (
        <CssText className={META_CLASS} style={type.meta}>
          {list.explanation}
        </CssText>
      ) : null}
    </View>
  )
}
