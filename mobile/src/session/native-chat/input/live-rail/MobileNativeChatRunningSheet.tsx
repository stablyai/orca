import type { ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { ArrowRightLeft, Plus } from 'lucide-react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { ListGroup, SectionHeader } from '../../../../components/list/ListGroup'
import { ListRow } from '../../../../components/list/ListRow'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { MobileNativeChatStopCircle, STOP_CIRCLE_SIZE } from './MobileNativeChatStopCircle'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { feedback, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileAgentChildRowText } from '../../../../worktree/agent-lineage/mobile-agent-child-row-text'
import { MobileNativeChatChecklist } from '../tasks/MobileNativeChatTaskList'
import { BackgroundTaskKindIcon } from '../tasks/BackgroundTaskKindIcon'
import { mobileBackgroundTaskSay } from '../tasks/mobile-background-task-copy'
import { backgroundTaskRowStopId } from '../../../../../../src/shared/agent-status/presentation/background-tasks/background-task-roster'
import type { AgentChildRowModel } from '../../../../../../src/shared/agent-status/presentation/agent-child-row-model'
import {
  liveRailClock,
  liveRailTaskName,
  liveRailWorkerName,
  liveRailWorkerPlacedDetail
} from './mobile-native-chat-live-rail-copy'
import {
  liveRailPlanDone,
  liveRailWorkerFailed,
  liveRailWorkerMovable,
  type LiveRailTask,
  type LiveRailWork,
  type LiveRailWorker
} from './mobile-native-chat-live-rail-model'

const SLOT = 20
const ROW_PAD = spacing.lg
const TIME_WIDTH = 48
const BUTTON_WIDTH = STOP_CIRCLE_SIZE

/** Everything still running, in one sheet: the plan, each background task and each worker, every
 *  one with its time. Tasks stop here; a worker opens, and stops from its own chat on the desktop. */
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
  supportsTaskStop,
  onOpenWorker,
  onMoveWorker,
  onNewWorker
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
  /** The host's own word that one Stop reaches all its background work. */
  offersStopAll: boolean
  /** Whether the host takes a Stop for one task; a nested row's stored canStop isn't enough. */
  supportsTaskStop: boolean
  onOpenWorker: ((worker: LiveRailWorker) => void) | null
  /** Moves a running worker to another computer; null when the host offers nowhere to go. */
  onMoveWorker: ((worker: LiveRailWorker) => void) | null
  /** Starts a new worker of this chat; null when the chat can't start one from here. */
  onNewWorker: (() => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const say = mobileBackgroundTaskSay(t)
  const failed = work.workers.filter(liveRailWorkerFailed)
  const workers = work.workers.filter((worker) => !liveRailWorkerFailed(worker))
  const taskRow = (task: LiveRailTask, depth: number): ReactNode[] => {
    const { trail } = mobileAgentChildRowText(task.row, hostNow, t)
    const name = liveRailTaskName(t, task)
    return [
      <Row
        key={task.row.id}
        glyph={<BackgroundTaskKindIcon kind={task.row.kind} size={18} color={colors.textMuted} />}
        title={name}
        detail={trail || null}
        time={taskClock(task.row, hostNow)}
        indent={depth}
        button={
          task.stopId === null ? null : (
            <MobileNativeChatStopCircle
              accessibilityLabel={say('stopTask', { value0: name })}
              pending={stoppingTasks.has(task.stopId)}
              onPress={() => task.stopId && onStopTask(task.stopId)}
            />
          )
        }
      />,
      ...task.row.owned.flatMap((owned) =>
        taskRow({ row: owned, stopId: backgroundTaskRowStopId(owned, supportsTaskStop) }, depth + 1)
      )
    ]
  }
  const workerRow = (worker: LiveRailWorker, settled: boolean) => (
    <Row
      key={worker.id}
      glyph={<MobileAgentIcon agentId={worker.agent ?? 'unknown'} size={18} />}
      title={liveRailWorkerName(worker)}
      detail={liveRailWorkerPlacedDetail(t, worker)}
      detailTone={worker.question ? 'amber' : settled ? 'red' : null}
      time={worker.startedAt && !settled ? liveRailClock(now - worker.startedAt) : null}
      onPress={onOpenWorker && !worker.question ? () => onOpenWorker(worker) : undefined}
      button={
        onMoveWorker && !settled && liveRailWorkerMovable(worker) ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(
              'components.native-chat.workerDock.moveName',
              'Move {{name}} to another computer',
              { name: liveRailWorkerName(worker) }
            )}
            hitSlop={spacing.sm}
            style={({ pressed }) => [styles.move, pressed && styles.pressed]}
            onPress={() => onMoveWorker(worker)}
          >
            <ArrowRightLeft size={16} color={colors.textMuted} strokeWidth={2} />
          </Pressable>
        ) : null
      }
    />
  )
  const plan = work.plan
  return (
    <BottomDrawer visible={visible} onClose={onClose} onAfterClose={onAfterClose}>
      <SheetHeader title={t('chat.liveRail.title', 'Running now')} onClose={onClose} />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        {failed.length ? (
          <>
            <SectionHeader first title={t('chat.liveRail.failedSection', 'Failed')} />
            <ListGroup separatorInset={ROW_PAD + SLOT + spacing.md}>
              {failed.map((worker) => workerRow(worker, true))}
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
              {workers.map((worker) => workerRow(worker, false))}
            </ListGroup>
          </>
        ) : null}
        {onNewWorker ? (
          <View style={styles.newWorker}>
            <ListGroup>
              <ListRow
                title={t('components.native-chat.workerDock.newWorker', 'New worker')}
                leading={<Plus size={16} color={colors.textPrimary} strokeWidth={2} />}
                onPress={onNewWorker}
              />
            </ListGroup>
          </View>
        ) : null}
        {offersStopAll ? (
          <MobilePendingButton
            label={t('chat.liveRail.stopAll', 'Stop all')}
            style={styles.stopAll}
            labelStyle={styles.stopAllLabel}
            spinnerColor={colors.statusRed}
            pending={stoppingAll}
            onPress={() => onStopTask()}
          />
        ) : null}
      </ScrollView>
    </BottomDrawer>
  )
}

/** A live task's clock runs; a finished one's stops where it settled. */
function taskClock(row: AgentChildRowModel, hostNow: number): string | null {
  if (row.firstObservedAt <= 0) {
    return null
  }
  if (!row.settled) {
    return liveRailClock(hostNow - row.firstObservedAt)
  }
  return row.settledAt !== undefined ? liveRailClock(row.settledAt - row.firstObservedAt) : null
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
  button: { width: BUTTON_WIDTH, alignItems: 'center' },
  move: { padding: spacing.xs },
  newWorker: { paddingTop: spacing.md },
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
