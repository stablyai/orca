import { memo, useContext, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { LIST_LEADING_SLOT } from '../../components/list/ListRow'
import { LitRow } from '../../components/list/LitRow'
import { usePressReadAhead } from '../../hooks/use-press-read-ahead'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { PickedRowContext } from '../../layout/list-beside'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useTitleLine } from '../../theme/use-title-line'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { taskKindLabel } from '../item-detail/mobile-tasks-item-comments'
import { taskStatusLabel } from '../item-detail/mobile-tasks-item-mapping'
import { taskItemIdentity } from '../item-detail/github-task-identity'
import { taskItemStateGlyph } from '../item-detail/mobile-tasks-item-state-glyph'
import { useTaskAge } from '../item-detail/use-task-age'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { TaskWorkspace } from '../task-workspaces/task-workspaces'
import { getLinearPriorityLabel } from '../hosted-review/mobile-tasks-hosted-review'
import { taskOpenedAt } from './task-entries'
import { taskPriority } from './task-priority'
import { TaskPriorityIcon } from './TaskPriorityIcon'
import { taskRowLine } from './task-row-lines'
import type { TaskSection } from './task-streams'

/** One task: its state, its title, one grey line, the agent on it and its age. */
export const TaskListRow = memo(function TaskListRow(props: {
  item: TaskItem
  section?: TaskSection
  workspace: TaskWorkspace | null
  /** More the list knows of it, after where it lives. */
  details?: string
  /** The finger has stayed on the row, a moment before its tap ends. */
  readAhead?: (item: TaskItem) => void
  onPress: (item: TaskItem) => void
}) {
  const { item, workspace } = props
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { section, details } = props
  const line = taskRowLine(item, { workspace, section, details }, t, colors)
  const priority = taskPriority(item)
  const picked = useContext(PickedRowContext)
  return (
    <TaskRow
      lit={item.provider !== 'gitlabTodo' && picked === taskItemIdentity(item)}
      glyph={taskItemStateGlyph(item, colors)}
      title={item.title}
      spoken={[
        taskKindLabel(item, t),
        taskStatusLabel(item, t),
        priority &&
          `${t('tasks.options.priority', 'Priority')}: ${getLinearPriorityLabel(t, priority)}`
      ]}
      agentType={workspace?.agentType}
      mark={
        priority ? (
          <View style={[styles.priority, priority === 1 && styles.priorityUrgent]}>
            <TaskPriorityIcon priority={priority} />
          </View>
        ) : null
      }
      line={line}
      at={new Date(taskOpenedAt(item)).toISOString()}
      accessibilityRole={item.provider === 'gitlabTodo' ? 'link' : 'button'}
      readAhead={() => props.readAhead?.(item)}
      onPress={() => props.onPress(item)}
    />
  )
})

/** A row shaped like the Sessions rows, for a task or a board's own card. */
export function TaskRow(props: {
  /** Its page stands beside the list. */
  lit?: boolean
  glyph: ReturnType<typeof taskItemStateGlyph>
  title: string
  /** What the glyph and the mark show, in words. */
  spoken: readonly (string | false | null | undefined)[]
  agentType?: TaskWorkspace['agentType']
  mark?: ReactNode
  line: ReturnType<typeof taskRowLine>
  at: string
  accessibilityRole?: 'button' | 'link'
  readAhead?: () => void
  onPress?: () => void
}) {
  const { glyph, line } = props
  const styles = useThemedStyles(stylesSheet)
  const pressReadAhead = usePressReadAhead(props.readAhead)
  const age = useTaskAge(props.at)
  const titleLine = useTitleLine()
  return (
    <Pressable
      accessibilityRole={props.accessibilityRole}
      accessibilityLabel={[props.title, ...props.spoken, line.lead?.text, line.text, age]
        .filter(Boolean)
        .join(', ')}
      aria-current={props.lit || undefined}
      {...pressReadAhead}
      disabled={!props.onPress}
      onPress={props.onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      {props.lit ? <LitRow /> : null}
      <View style={[styles.lane, titleLine]}>
        <glyph.icon size={18} color={glyph.color} strokeWidth={2} />
      </View>
      <View style={styles.text}>
        <View style={styles.titleLine}>
          <Text style={styles.title} numberOfLines={2}>
            {props.title}
          </Text>
          {props.agentType ? (
            <View style={[styles.agent, titleLine]}>
              <MobileAgentIcon agentId={props.agentType} size={14} />
            </View>
          ) : null}
        </View>
        <View style={styles.line}>
          {props.mark}
          <Text style={styles.where} numberOfLines={1}>
            {line.lead ? (
              <Text style={{ color: line.lead.color }}>{`${line.lead.text} · `}</Text>
            ) : null}
            {line.text}
          </Text>
          <Text style={styles.age}>{age}</Text>
        </View>
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 11
  },
  pressed: { backgroundColor: colors.translucentFill },
  lane: {
    width: LIST_LEADING_SLOT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  text: { flex: 1, minWidth: 0, gap: 1 },
  titleLine: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  title: { ...type.rowTitle, flex: 1, minWidth: 0, fontWeight: '400', color: colors.textPrimary },
  // Toned down like the Sessions marks, on the title's first line.
  agent: { justifyContent: 'center', opacity: 0.55 },
  line: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  // The bars stand on the text's baseline; the taller Urgent square centres on its capitals.
  priority: { marginRight: -spacing.xxs },
  priorityUrgent: { top: 2 },
  where: { ...type.rowSubtitle, flex: 1, minWidth: 0, color: colors.textMuted },
  age: { ...type.meta, flexShrink: 0, color: colors.textMuted }
}))
