import { memo, useMemo, useState } from 'react'
import { Dimensions, type LayoutChangeEvent } from 'react-native'
import {
  Activity,
  Bot,
  ChevronDown,
  CircleHelp,
  SquareTerminal,
  Workflow
} from 'lucide-react-native'
import type { AgentChildRowModel } from '../../../../../../src/shared/agent-status/presentation/agent-child-row-model'
import type { AgentSessionBackgroundTask } from '../../../../../../src/shared/agent-session/background-tasks/agent-session-background-task-wire'
import { mobileBackgroundTaskSay } from './mobile-background-task-copy'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Button } from '../../../../ui/components/Button'
import { Text } from '../../../../ui/components/Text'
import { Icon, ICON_STROKE } from '../../../../ui/icon'
import { MotionSurface, Pressable, ScrollView, View } from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import type { UiColors } from '../../../../ui/theme/tokens'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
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
import type { MobileStructuredBackgroundTasks } from './use-mobile-structured-background-tasks'
import {
  useMobileBackgroundTaskStops,
  type MobileBackgroundTaskStopping as Stopping
} from './use-mobile-background-task-stops'
import {
  mobileAgentChildRowName,
  mobileAgentChildRowText
} from '../../../../worktree/agent-lineage/mobile-agent-child-row-text'
import { TRAY_STRIP_CLASS, useTrayStripListClass } from './mobile-native-chat-tray-strip-styles'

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
  const colors = useUiColors()
  const props = { size, color: color ?? kindIconColor(colors, kind), strokeWidth: ICON_STROKE }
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

function kindIconColor(colors: UiColors, kind: TaskKind): string {
  return kind === 'monitor' ? colors.warningText : colors.mutedForeground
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
  const t = useMobileTranslation()
  const say = mobileBackgroundTaskSay(t)
  const { lead, trail } = mobileAgentChildRowText(row, now, t)
  const meta = backgroundTaskRowMeta(row, hostNow)
  const stopId = backgroundTaskRowStopId(row, supportsTaskStop)
  const busy = stopId !== null && stopping.taskIds.has(stopId)
  return (
    <>
      <View testID="background-task-row" className="min-h-8 flex-row items-center gap-2">
        <BackgroundTaskKindIcon kind={row.kind} size={16} />
        <AgentStateDot state={row.displayState} />
        <Text variant="caption" numberOfLines={1} ellipsizeMode="tail" className="min-w-0 flex-1">
          <Text variant="caption" weight="medium">
            {lead}
          </Text>
          {trail ? (
            <Text variant="caption" tone="muted">
              {` · ${trail}`}
            </Text>
          ) : null}
        </Text>
        {meta ? (
          // Reticks every second; screen readers hear the row's state, not its clock.
          <Text
            variant="caption"
            tone="muted"
            className="font-mono"
            importantForAccessibility="no"
            accessibilityElementsHidden
          >
            {meta}
          </Text>
        ) : null}
        {stopId !== null ? (
          // Held until the task's row leaves after a confirmed stop.
          <Button
            label={say('stop')}
            accessibilityLabel={say('stopTask', { value0: mobileAgentChildRowName(row, t) })}
            variant="tertiary"
            size="sm"
            loading={busy}
            onPress={() => onStop(stopId)}
          />
        ) : null}
      </View>
      {row.owned.length > 0 ? (
        // Work a child owns (its shell, a nested agent) reads beneath it, not in its kind's group.
        <View className="ml-4">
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
  const stripList = useTrayStripListClass()
  const colors = useUiColors()
  const t = useMobileTranslation()
  const say = useMemo(() => mobileBackgroundTaskSay(t), [t])
  const { view, rowContext } = tasks
  const [expanded, setExpanded] = useState(false)
  // Seed from usable window width to avoid changing form after first layout.
  const [narrow, setNarrow] = useState(
    () => Dimensions.get('window').width - 2 * 16 < NARROW_STRIP_WIDTH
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
    <View className={stripList} onLayout={onLayout} testID="background-tasks-strip">
      <View className={TRAY_STRIP_CLASS.box}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={backgroundTasksHeaderText(header)}
          hitSlop={4}
          onPress={() => setExpanded(!expanded)}
        >
          {({ pressed }) => (
            <MotionSurface
              className={TRAY_STRIP_CLASS.header}
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              <View className="min-w-0 flex-1 flex-row items-center gap-1 overflow-hidden">
                {header.segments.map((segment, index) => {
                  return (
                    // Every piece may shrink, so large Dynamic Type ellipsizes the header instead of clipping it.
                    <View
                      key={segment.kind ?? 'total'}
                      className="min-w-0 shrink flex-row items-center gap-1"
                    >
                      {index > 0 ? (
                        <Text variant="caption" tone="muted">
                          ·
                        </Text>
                      ) : null}
                      {segment.kind ? (
                        <BackgroundTaskKindIcon
                          kind={segment.kind}
                          size={16}
                          color={view.isMonitoring ? undefined : colors.faintForeground}
                        />
                      ) : null}
                      <Text
                        variant="caption"
                        weight="medium"
                        numberOfLines={1}
                        ellipsizeMode="tail"
                        className="shrink"
                      >
                        {segment.text}
                      </Text>
                    </View>
                  )
                })}
                {header.detail ? (
                  <Text
                    variant="caption"
                    tone="muted"
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    className="shrink"
                  >
                    {header.segments.length > 0 ? `— ${header.detail}` : header.detail}
                  </Text>
                ) : null}
              </View>
              <View className={expanded ? 'rotate-180' : undefined}>
                <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
              </View>
            </MotionSurface>
          )}
        </Pressable>
        {expanded ? (
          <ScrollView
            className="max-h-[220px] border-t-[0.5px] border-separator"
            nestedScrollEnabled
          >
            {groups.length > 0 ? (
              groups.map((group) => (
                <View key={group.kind} className="px-3 py-1">
                  <Text variant="footnote" tone="muted" className={TRAY_STRIP_CLASS.groupLabel}>
                    {backgroundTaskGroupLabel(group.kind, say)}
                  </Text>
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
              <Text variant="caption" tone="muted" className="p-3">
                {say('detailsUnavailable')}
              </Text>
            )}
            {view.incomplete && groups.length > 0 ? (
              <Text variant="caption" tone="muted" className="p-3">
                {say('detailsUnavailable')}
              </Text>
            ) : null}
            {view.offersStopAll ? (
              <Button
                label={say('stop')}
                accessibilityLabel={say('stopAll')}
                variant="tertiary"
                size="sm"
                loading={stopping.all}
                onPress={() => onStop()}
                className="mx-2 self-start"
              />
            ) : null}
          </ScrollView>
        ) : null}
      </View>
    </View>
  )
}

export const MobileNativeChatBackgroundTasks = memo(MobileNativeChatBackgroundTasksImpl)
