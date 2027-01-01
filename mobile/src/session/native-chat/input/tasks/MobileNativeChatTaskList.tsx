import { useContext, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import {
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  CircleMinus,
  CircleX,
  ListChecks
} from 'lucide-react-native'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'
import {
  diffNativeChatTaskLists,
  nativeChatCompletedTaskCount,
  nativeChatTaskChangeWords,
  nativeChatTaskLabel,
  occurrenceKeyed,
  type NativeChatTask,
  type NativeChatTaskList as TaskList
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import { nativeChatTaskListCopy } from './native-chat-task-list-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useMobileNativeChatOpenedDetail } from '../../visual/mobile-native-chat-opened-detail'
import {
  toolStylesSheet,
  toolType
} from '../../transcript/tool-results/mobile-native-chat-tool-styles'
import { MobileNativeChatLeaveTailContext } from '../../transcript/viewport/mobile-native-chat-leave-tail-context'
import { useMobileNativeChatDisclosure } from '../../transcript/viewport/mobile-native-chat-disclosure-store'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../../../theme/themed-styles'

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
  renderLabel,
  fontScale
}: {
  task: NativeChatTask
  label?: string
  renderLabel?: RenderTaskLabel
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const copy = nativeChatTaskListCopy(t)
  const statusWord = {
    completed: copy.completed,
    in_progress: copy.inProgress,
    pending: copy.pending,
    skipped: copy.skipped,
    failed: copy.failed
  }
  const Icon = TASK_ICONS[task.status]
  const active = task.status === 'in_progress'
  const iconColor =
    task.status === 'failed' ? colors.statusRed : active ? colors.textPrimary : colors.textMuted
  const text = label ?? nativeChatTaskLabel(task)
  return (
    <View
      style={styles.taskRow}
      accessibilityLabel={t('chat.taskList.taskStatus', '{{status}}: {{task}}', {
        status: statusWord[task.status],
        task: text
      })}
    >
      <View style={[styles.taskIcon, { height: toolType(fontScale).row.lineHeight }]}>
        <Icon size={14 * fontScale} color={iconColor} strokeWidth={2} />
      </View>
      {renderLabel ? (
        <View style={styles.shrinkable}>{renderLabel(text)}</View>
      ) : (
        <Text
          style={[
            styles.taskText,
            toolType(fontScale).row,
            active && styles.taskActive,
            !label && (task.status === 'completed' || task.status === 'skipped') && styles.struck
          ]}
        >
          {text}
        </Text>
      )}
    </View>
  )
}

/** `renderLabel` draws each step's text, for checklists whose steps are markdown. */
export function MobileNativeChatChecklist({
  list,
  renderLabel,
  fontScale
}: {
  list: TaskList
  renderLabel?: RenderTaskLabel
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  return list.tasks.length === 0 ? (
    <Text style={[styles.lineMeta, toolType(fontScale).meta]}>
      {nativeChatTaskListCopy(t).empty}
    </Text>
  ) : (
    <View style={styles.taskList}>
      {occurrenceKeyed(list.tasks, (task) => task.content).map(([task, key]) => (
        <TaskRow key={key} task={task} renderLabel={renderLabel} fontScale={fontScale} />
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
  const styles = useThemedStyles(toolStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [open, setOpen] = useMobileNativeChatDisclosure(disclosureKey, false)
  const leaveTail = useContext(MobileNativeChatLeaveTailContext)
  return (
    <View>
      <Pressable
        style={({ pressed }) => [styles.taskDisclosure, pressed && pressedStyle]}
        onPress={() => {
          leaveTail?.(!open)
          setOpen(!open)
        }}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
      >
        <Text style={[styles.lineMeta, toolType(fontScale).meta]}>
          {nativeChatTaskListCopy(t).showAll}
        </Text>
        <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={90}>
          <ChevronRight size={14 * fontScale} color={colors.textMuted} strokeWidth={2} />
        </DisclosureChevron>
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
  const styles = useThemedStyles(toolStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const completed = nativeChatCompletedTaskCount(list)
  const copy = nativeChatTaskListCopy(t, { completed, total: list.tasks.length })
  const changes = previous ? diffNativeChatTaskLists(previous, list) : null
  const type = toolType(fontScale)
  return (
    <View style={styles.taskCard}>
      <View style={styles.taskHeader} accessibilityLabel={copy.progress}>
        <ListChecks size={15 * fontScale} color={colors.textMuted} strokeWidth={2} />
        <Text style={[styles.lineMeta, styles.taskTitle, type.meta]}>{copy.title}</Text>
        <Text style={[styles.lineMeta, type.meta]}>{`${completed}/${list.tasks.length}`}</Text>
      </View>
      {changes ? (
        <>
          {changes.length > 0 ? (
            <View style={styles.taskList}>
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
            <Text style={[styles.lineMeta, type.meta]}>{copy.unchanged}</Text>
          )}
          <FullList list={list} fontScale={fontScale} disclosureKey={disclosureKey} />
        </>
      ) : (
        <MobileNativeChatChecklist list={list} fontScale={fontScale} />
      )}
      {list.explanation ? (
        <Text style={[styles.lineMeta, type.meta]}>{list.explanation}</Text>
      ) : null}
    </View>
  )
}
