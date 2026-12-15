import { useTrayStripListStyle } from './mobile-native-chat-tray-strip-styles'
import { trayStripStylesSheet } from './mobile-native-chat-tray-strip-styles'
import { memo, useContext, useMemo, useState } from 'react'
import {
  Dimensions,
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native'
import {
  Activity,
  Bot,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  SquareTerminal,
  Workflow
} from 'lucide-react-native'
import type { AgentChildRowModel } from '../../../../../../src/shared/agent-status/presentation/agent-child-row-model'
import type { AgentSessionBackgroundTask } from '../../../../../../src/shared/agent-session/background-tasks/agent-session-background-task-wire'
import { mobileBackgroundTaskSay } from './mobile-background-task-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import {
  backgroundTasksHeaderContent,
  backgroundTasksHeaderText,
  NARROW_BACKGROUND_TASKS_STRIP_REM
} from '../../../../../../src/shared/agent-status/presentation/background-tasks/background-task-header-content'
import {
  backgroundTaskGroupLabel,
  backgroundTaskRowMeta,
  backgroundTaskRowStopId,
  backgroundTasksStripTicks,
  buildBackgroundTaskGroups,
  buildBackgroundTaskGroupsFromViews
} from '../../../../../../src/shared/agent-status/presentation/background-tasks/background-task-roster'
import { AgentStateDot } from '../../../../agents/presentation/AgentStateDot'
import { useNow } from '../../../../hooks/use-now'
import { radii, spacing, typography, type MobilePalette } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { MobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'
import {
  useMobileBackgroundTaskStops,
  type MobileBackgroundTaskStopping as Stopping
} from './use-mobile-background-task-stops'
import {
  mobileAgentChildRowName,
  mobileAgentChildRowText
} from '../../../../worktree/agent-lineage/mobile-agent-child-row-text'
import { MobileNativeChatRowOverlaysContext } from '../../transcript/message-actions/mobile-native-chat-row-overlays'

type TaskKind = AgentSessionBackgroundTask['kind']

export function BackgroundTaskKindIcon({
  kind,
  size,
  color
}: {
  kind: TaskKind
  size: number
  /** Defaults to the strip's tone, where a monitor reads as live. */
  color?: string
}): React.JSX.Element {
  const colors = useMobileColors()
  const props = { size, color: color ?? kindIconColor(colors, kind), strokeWidth: 2 }
  switch (kind) {
    case 'agent':
      return <Bot {...props} />
    case 'command':
      return <SquareTerminal {...props} />
    case 'monitor':
      return <Activity {...props} />
    case 'workflow':
      return <Workflow {...props} />
    case 'unknown':
      return <CircleHelp {...props} />
  }
}

// React Native has no root font; its points stand in for desktop's 16 px rem.
const NARROW_STRIP_WIDTH = NARROW_BACKGROUND_TASKS_STRIP_REM * 16

function kindIconColor(colors: MobilePalette, kind: TaskKind): string {
  return kind === 'monitor' ? colors.agentWorking : colors.textMuted
}

function TaskRow({
  row,
  now,
  hostNow,
  supportsTaskStop,
  stopping,
  onStop
}: {
  row: AgentChildRowModel
  now: number
  /** `now` on the host's clock, which stamps every elapsed anchor. */
  hostNow: number
  supportsTaskStop: boolean
  stopping: Stopping
  onStop: (taskId: string) => void
}): React.JSX.Element {
  const { openSubagent } = useContext(MobileNativeChatRowOverlaysContext)
  const shownId = row.kind === 'agent' && openSubagent ? row.providerId : undefined
  const strip = useThemedStyles(trayStripStylesSheet)
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const say = mobileBackgroundTaskSay(t)
  const { lead, trail } = mobileAgentChildRowText(row, now, t)
  const meta = backgroundTaskRowMeta(row, hostNow)
  const stopId = backgroundTaskRowStopId(row, supportsTaskStop)
  const busy = stopId !== null && stopping.taskIds.has(stopId)
  return (
    <>
      <View testID="background-task-row" style={styles.row}>
        <BackgroundTaskKindIcon kind={row.kind} size={14} />
        <AgentStateDot state={row.displayState} />
        <Pressable
          disabled={shownId === undefined}
          accessibilityRole={shownId === undefined ? undefined : 'button'}
          accessibilityLabel={
            shownId === undefined
              ? undefined
              : t('session.backgroundTask.openAgent', 'Open {{value0}}', {
                  value0: mobileAgentChildRowName(row)
                })
          }
          style={({ pressed }) => [styles.opens, pressed && strip.pressed]}
          onPress={() => shownId !== undefined && openSubagent?.(shownId)}
        >
          <Text style={styles.rowText} numberOfLines={1} ellipsizeMode="tail">
            <Text style={styles.lead}>{lead}</Text>
            {trail ? <Text style={styles.trail}>{` · ${trail}`}</Text> : null}
          </Text>
          {shownId !== undefined ? (
            <ChevronRight size={12} color={colors.textMuted} strokeWidth={2} />
          ) : null}
        </Pressable>
        {meta ? (
          // Reticks every second; screen readers hear the row's state, not its clock.
          <Text style={styles.meta} importantForAccessibility="no" accessibilityElementsHidden>
            {meta}
          </Text>
        ) : null}
        {stopId !== null ? (
          // Held until the task's row leaves after a confirmed stop.
          <MobilePendingButton
            label={say('stop')}
            accessibilityLabel={say('stopTask', { value0: mobileAgentChildRowName(row, t) })}
            hitSlop={6}
            style={styles.textAction}
            labelStyle={styles.actionLabel}
            spinnerColor={colors.textPrimary}
            pending={busy}
            onPress={() => onStop(stopId)}
          />
        ) : null}
      </View>
      {row.owned.length > 0 ? (
        // Work a child owns (its shell, a nested agent) reads beneath it, not in its kind's group.
        <View style={styles.owned}>
          {row.owned.map((owned) => (
            <TaskRow
              key={owned.id}
              row={owned}
              now={now}
              hostNow={hostNow}
              supportsTaskStop={supportsTaskStop}
              stopping={stopping}
              onStop={onStop}
            />
          ))}
        </View>
      ) : null}
    </>
  )
}

// Keep disclosure/stop state mounted across temporary empty rosters during sequential fan-out.
function MobileNativeChatBackgroundTasksImpl({
  tasks
}: {
  tasks: MobileStructuredBackgroundTasks
}): React.JSX.Element | null {
  const strip = useThemedStyles(trayStripStylesSheet)
  const stripList = useTrayStripListStyle()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const say = useMemo(() => mobileBackgroundTaskSay(t), [t])
  const { view, rowContext } = tasks
  const [expanded, setExpanded] = useState(false)
  // Seed from usable window width to avoid changing form after first layout.
  const [narrow, setNarrow] = useState(
    () => Dimensions.get('window').width - 2 * spacing.lg < NARROW_STRIP_WIDTH
  )
  const { stopping, onStop } = useMobileBackgroundTaskStops(tasks)
  const groups = useMemo(
    () =>
      view.children !== undefined
        ? buildBackgroundTaskGroupsFromViews(view.children, rowContext)
        : buildBackgroundTaskGroups(view.tasks, view.settledTasks, say),
    [view.children, view.tasks, view.settledTasks, rowContext, say]
  )
  const now = useNow(1_000, view.show && backgroundTasksStripTicks(groups, expanded))
  // A coordinator's feed can hold only its workers' presence; they have their own strip.
  if (!view.show || (view.workerDock && groups.length === 0 && !view.incomplete)) {
    return null
  }
  // Elapsed anchors are host-stamped; read them on the host's clock, as the turn bar's start is.
  const hostNow = now - rowContext.hostClockOffsetMs
  const header = backgroundTasksHeaderContent(groups, { narrow, now: hostNow }, say)

  const onLayout = (event: LayoutChangeEvent): void => {
    setNarrow(event.nativeEvent.layout.width < NARROW_STRIP_WIDTH)
  }

  return (
    <View style={stripList} onLayout={onLayout} testID="background-tasks-strip">
      <View style={strip.box}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={backgroundTasksHeaderText(header)}
          hitSlop={spacing.xs}
          style={({ pressed }) => [strip.header, pressed && strip.pressed]}
          onPress={() => setExpanded(!expanded)}
        >
          <View style={styles.headerText}>
            {header.segments.map((segment, index) => {
              return (
                <View key={segment.kind ?? 'total'} style={styles.segment}>
                  {index > 0 ? <Text style={styles.separator}>·</Text> : null}
                  {segment.kind ? (
                    <BackgroundTaskKindIcon
                      kind={segment.kind}
                      size={14}
                      color={segment.kind === 'monitor' ? undefined : colors.textSecondary}
                    />
                  ) : null}
                  <Text style={styles.segmentText} numberOfLines={1} ellipsizeMode="tail">
                    {segment.text}
                  </Text>
                </View>
              )
            })}
            {header.detail ? (
              <Text style={styles.detail} numberOfLines={1} ellipsizeMode="tail">
                {header.segments.length > 0 ? `— ${header.detail}` : header.detail}
              </Text>
            ) : null}
          </View>
          <View style={expanded ? strip.caretOpen : undefined}>
            <ChevronDown size={14} color={colors.textMuted} strokeWidth={2} />
          </View>
        </Pressable>
        {expanded ? (
          <ScrollView style={styles.body} nestedScrollEnabled>
            {groups.length > 0 ? (
              groups.map((group) => (
                <View key={group.kind} style={styles.group}>
                  <Text style={strip.groupLabel}>{backgroundTaskGroupLabel(group.kind, say)}</Text>
                  {group.tasks.map((entry) => (
                    <TaskRow
                      key={entry.row.id}
                      row={entry.row}
                      now={now}
                      hostNow={hostNow}
                      supportsTaskStop={view.supportsStop}
                      stopping={stopping}
                      onStop={onStop}
                    />
                  ))}
                </View>
              ))
            ) : (
              <Text style={styles.unavailable}>{say('detailsUnavailable')}</Text>
            )}
            {view.incomplete && groups.length > 0 ? (
              <Text style={styles.unavailable}>{say('detailsUnavailable')}</Text>
            ) : null}
            {view.offersStopAll ? (
              <MobilePendingButton
                label={say('stop')}
                accessibilityLabel={say('stopAll')}
                hitSlop={6}
                style={[styles.textAction, styles.stopAll]}
                labelStyle={styles.actionLabel}
                spinnerColor={colors.textPrimary}
                pending={stopping.all}
                onPress={() => onStop()}
              />
            ) : null}
          </ScrollView>
        ) : null}
      </View>
    </View>
  )
}

export const MobileNativeChatBackgroundTasks = memo(MobileNativeChatBackgroundTasksImpl)

// hitSlop requests 44pt hit rects; compact native parent bounds still limit their reach.
const MIN_TOUCH_TARGET = 44

const stylesSheet = themedStyleSheet((colors) => ({
  headerText: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    overflow: 'hidden'
  },
  // Every piece may shrink, so large Dynamic Type ellipsizes the header instead of clipping it.
  segment: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 1,
    minWidth: 0
  },
  separator: {
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  segmentText: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '500'
  },
  detail: {
    flexShrink: 1,
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  body: {
    maxHeight: 220,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle
  },
  group: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xs
  },
  row: {
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  owned: {
    marginLeft: spacing.lg
  },
  // The row's height, so a name is a full tap target where it opens its agent.
  opens: {
    flex: 1,
    minWidth: 0,
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    fontSize: typography.metaSize
  },
  lead: {
    color: colors.textPrimary,
    fontWeight: '500'
  },
  trail: {
    color: colors.textMuted
  },
  meta: {
    color: colors.textMuted,
    fontSize: 10,
    fontFamily: typography.monoFamily
  },
  unavailable: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    padding: spacing.md
  },
  textAction: {
    minHeight: 32,
    minWidth: MIN_TOUCH_TARGET,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control
  },
  stopAll: {
    alignSelf: 'flex-start',
    marginHorizontal: spacing.sm
  },
  actionLabel: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '500'
  }
}))
