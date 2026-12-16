import type { ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { ListGroup, SectionHeader } from '../../../../components/list/ListGroup'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { feedback, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileAgentChildRowText } from '../../../../worktree/agent-lineage/mobile-agent-child-row-text'
import { MobileNativeChatChecklist } from '../tasks/MobileNativeChatTaskList'
import { BackgroundTaskKindIcon } from '../tasks/BackgroundTaskKindIcon'
import { mobileBackgroundTaskSay } from '../tasks/mobile-background-task-copy'
import {
  liveRailClock,
  liveRailTaskName,
  liveRailWorkerDetail,
  liveRailWorkerName
} from './mobile-native-chat-live-rail-copy'
import {
  liveRailPlanDone,
  liveRailWorkerCanStop,
  liveRailWorkerFailed,
  type LiveRailTask,
  type LiveRailWork,
  type LiveRailWorker
} from './mobile-native-chat-live-rail-model'
import type { MobileWorkerDockActions } from './use-mobile-worker-dock-actions'

const SLOT = 20
const ROW_PAD = spacing.lg
const TIME_WIDTH = 48
const BUTTON_WIDTH = 68

/** Everything still running, in one sheet: the plan, each background task and each worker, every
 *  one with its time and its Stop in the same column. */
export function MobileNativeChatRunningSheet({
  visible,
  onClose,
  onAfterClose,
  work,
  now,
  hostNow,
  stoppingTasks,
  stoppingAll,
  onStopTask,
  offersStopAll,
  workerActions,
  onOpenWorker
}: {
  visible: boolean
  onClose: () => void
  onAfterClose: () => void
  work: LiveRailWork
  now: number
  /** `now` on the host's clock, which stamps a task's start. */
  hostNow: number
  stoppingTasks: ReadonlySet<string>
  stoppingAll: boolean
  /** No id stops every background task. */
  onStopTask: (taskId?: string) => void
  offersStopAll: boolean
  workerActions: MobileWorkerDockActions | null
  onOpenWorker: ((worker: LiveRailWorker) => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const say = mobileBackgroundTaskSay(t)
  const failed = work.workers.filter(liveRailWorkerFailed)
  const workers = work.workers.filter((worker) => !liveRailWorkerFailed(worker))
  const stopLabel = t('chat.liveRail.stop', 'Stop')
  const stoppableWorkers = workerActions ? workers.filter(liveRailWorkerCanStop) : []
  const stoppableTasks = work.tasks.filter((task) => task.stopId !== null)
  const stopAll =
    stoppableTasks.length + stoppableWorkers.length > 1 || (offersStopAll && work.tasks.length > 0)
  const taskRow = (task: LiveRailTask, depth: number): ReactNode[] => {
    const { trail } = mobileAgentChildRowText(task.row, hostNow, t)
    const name = liveRailTaskName(t, task)
    return [
      <Row
        key={task.row.id}
        glyph={<BackgroundTaskKindIcon kind={task.row.kind} size={18} color={colors.textMuted} />}
        title={name}
        detail={trail || null}
        time={
          task.row.firstObservedAt > 0 ? liveRailClock(hostNow - task.row.firstObservedAt) : null
        }
        indent={depth}
        button={
          task.stopId === null ? null : (
            <SmallButton
              label={stopLabel}
              accessibilityLabel={say('stopTask', { value0: name })}
              pending={stoppingTasks.has(task.stopId)}
              onPress={() => task.stopId && onStopTask(task.stopId)}
            />
          )
        }
      />,
      ...task.row.owned.flatMap((owned) =>
        taskRow(
          { row: owned, stopId: owned.canStop ? (owned.providerId ?? null) : null },
          depth + 1
        )
      )
    ]
  }
  const workerRow = (worker: LiveRailWorker, action: 'stop' | 'clear') => {
    const name = liveRailWorkerName(worker)
    const clearable = action === 'clear' && Boolean(worker.settlement)
    const stoppable = action === 'stop' && liveRailWorkerCanStop(worker)
    return (
      <Row
        key={worker.id}
        glyph={<MobileAgentIcon agentId={worker.agent ?? 'unknown'} size={18} />}
        title={name}
        detail={liveRailWorkerDetail(t, worker)}
        detailTone={worker.question ? 'amber' : action === 'clear' ? 'red' : null}
        time={worker.startedAt && action === 'stop' ? liveRailClock(now - worker.startedAt) : null}
        onPress={onOpenWorker && !worker.question ? () => onOpenWorker(worker) : undefined}
        button={
          workerActions && (clearable || stoppable) ? (
            <SmallButton
              label={clearable ? t('chat.liveRail.clear', 'Clear') : stopLabel}
              accessibilityLabel={
                clearable
                  ? t('chat.liveRail.clearWorker', 'Clear {{value0}}', { value0: name })
                  : t('chat.liveRail.stopWorker', 'Stop {{value0}}', { value0: name })
              }
              pending={workerActions.pending.has(worker.dispatchId)}
              onPress={() =>
                clearable && worker.settlement
                  ? workerActions.clear([
                      { dispatchId: worker.dispatchId, settlement: worker.settlement }
                    ])
                  : workerActions.stop(worker.dispatchId)
              }
            />
          ) : null
        }
      />
    )
  }
  const plan = work.plan
  return (
    <BottomDrawer visible={visible} onClose={onClose} onAfterClose={onAfterClose}>
      <SheetHeader title={t('chat.liveRail.title', 'Running now')} onClose={onClose} />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        {failed.length ? (
          <>
            <SectionHeader first title={t('chat.liveRail.failedSection', 'Failed')} />
            <ListGroup separatorInset={ROW_PAD + SLOT + spacing.md}>
              {failed.map((worker) => workerRow(worker, 'clear'))}
            </ListGroup>
          </>
        ) : null}
        {plan && plan.tasks.length ? (
          <>
            <SectionHeader
              first={!failed.length}
              title={t('chat.liveRail.planSection', 'Plan')}
              trailing={t('chat.liveRail.planProgress', '{{value0}} of {{value1}} done', {
                value0: liveRailPlanDone(plan),
                value1: plan.tasks.length
              })}
            />
            <ListGroup>
              <View key="plan" style={styles.plan}>
                <MobileNativeChatChecklist list={plan} fontScale={1} />
              </View>
            </ListGroup>
          </>
        ) : null}
        {work.tasks.length || work.unlisted ? (
          <>
            <SectionHeader
              first={!failed.length && !plan?.tasks.length}
              title={t('chat.liveRail.tasksSection', 'In the background')}
            />
            {work.tasks.length ? (
              <ListGroup separatorInset={ROW_PAD + SLOT + spacing.md}>
                {work.tasks.flatMap((task) => taskRow(task, 0))}
              </ListGroup>
            ) : null}
            {work.unlisted ? <Text style={styles.note}>{say('detailsUnavailable')}</Text> : null}
          </>
        ) : null}
        {workers.length ? (
          <>
            <SectionHeader title={t('chat.liveRail.workersSection', 'Workers')} />
            <ListGroup separatorInset={ROW_PAD + SLOT + spacing.md}>
              {workers.map((worker) => workerRow(worker, 'stop'))}
            </ListGroup>
          </>
        ) : null}
        {stopAll ? (
          <MobilePendingButton
            label={t('chat.liveRail.stopAll', 'Stop all')}
            style={styles.stopAll}
            labelStyle={styles.stopAllLabel}
            spinnerColor={colors.statusRed}
            pending={stoppingAll}
            onPress={() => {
              if (stoppableTasks.length || offersStopAll) {
                onStopTask()
              }
              stoppableWorkers.forEach((worker) => workerActions?.stop(worker.dispatchId))
            }}
          />
        ) : null}
      </ScrollView>
    </BottomDrawer>
  )
}

/** One line of the sheet: glyph, name over detail, time, then the button column every row keeps. */
function Row({
  glyph,
  title,
  detail,
  detailTone = null,
  time,
  button,
  indent = 0,
  onPress
}: {
  glyph: ReactNode
  title: string
  detail: string | null
  detailTone?: 'amber' | 'red' | null
  time: string | null
  button: ReactNode
  indent?: number
  onPress?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const words = (
    <View style={styles.words}>
      <Text style={styles.title} numberOfLines={2}>
        {title}
      </Text>
      {detail ? (
        <Text
          style={[
            styles.detail,
            detailTone === 'amber' && styles.amber,
            detailTone === 'red' && styles.red
          ]}
          numberOfLines={1}
        >
          {detail}
        </Text>
      ) : null}
    </View>
  )
  return (
    <View style={[styles.row, indent > 0 && { paddingLeft: ROW_PAD + indent * spacing.lg }]}>
      <View style={styles.slot}>{glyph}</View>
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          style={({ pressed }) => [styles.words, pressed && styles.pressed]}
          onPress={onPress}
        >
          {words}
        </Pressable>
      ) : (
        words
      )}
      <Text style={styles.time} importantForAccessibility="no" accessibilityElementsHidden>
        {time ?? ''}
      </Text>
      <View style={styles.button}>{button}</View>
    </View>
  )
}

function SmallButton(props: {
  label: string
  accessibilityLabel: string
  pending: boolean
  onPress: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <MobilePendingButton
      {...props}
      hitSlop={6}
      style={styles.small}
      labelStyle={styles.smallLabel}
      spinnerColor={colors.textSecondary}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  scroll: { flexGrow: 0 },
  // The drawer already holds its content on the 16 pt edges.
  content: { paddingBottom: spacing.xl },
  row: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: ROW_PAD,
    paddingRight: spacing.md,
    paddingVertical: spacing.sm
  },
  slot: { width: SLOT, alignItems: 'center' },
  words: { flex: 1, minWidth: 0 },
  pressed: { opacity: feedback.pressedOpacity },
  title: { color: colors.textPrimary, fontSize: 16, lineHeight: 21, fontWeight: '500' },
  detail: { color: colors.textMuted, fontSize: 13, lineHeight: 18 },
  amber: { color: colors.statusAmberText },
  red: { color: colors.statusRed },
  time: {
    width: TIME_WIDTH,
    textAlign: 'right',
    color: colors.textMuted,
    fontSize: 14,
    fontVariant: ['tabular-nums']
  },
  button: { width: BUTTON_WIDTH, alignItems: 'stretch' },
  small: {
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.translucentFill
  },
  smallLabel: { color: colors.textPrimary, fontSize: 14, fontWeight: '600' },
  plan: { paddingHorizontal: ROW_PAD, paddingVertical: spacing.sm },
  note: {
    color: colors.textMuted,
    fontSize: 13,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm
  },
  stopAll: {
    marginTop: spacing.xl,
    minHeight: 50,
    borderRadius: radii.surface,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sheetGroup,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle
  },
  stopAllLabel: { color: colors.statusRed, fontSize: 17, fontWeight: '600' }
}))
