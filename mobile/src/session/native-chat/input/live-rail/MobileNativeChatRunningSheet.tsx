import { createContext, use, useContext, useMemo, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { SheetHeader } from '../../../../components/nav-bar/SheetHeader'
import { ListGroup, SectionHeader } from '../../../../components/list/ListGroup'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { MobileNativeChatStopCircle, STOP_CIRCLE_SIZE } from './MobileNativeChatStopCircle'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { feedback, radii, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileAgentChildRowText } from '../../../../worktree/agent-lineage/mobile-agent-child-row-text'
import { MobileNativeChatChecklist } from '../tasks/MobileNativeChatTaskList'
import { MobileNativeChatWorkflowRows } from './MobileNativeChatWorkflowRows'
import { ElapsedTime, SheetClock, StateAge } from './mobile-native-chat-running-sheet-clock'
import { BackgroundTaskKindIcon } from '../tasks/BackgroundTaskKindIcon'
import { mobileBackgroundTaskSay } from '../tasks/mobile-background-task-copy'
import { backgroundTaskRowStopId } from '#shared/agent-status/presentation/background-tasks/background-task-roster'
import {
  liveRailClock,
  liveRailTaskName,
  liveRailWorkerDetail,
  liveRailWorkerName
} from './mobile-native-chat-live-rail-copy'
import {
  liveRailNotAllRunning,
  liveRailOnlyFinished,
  liveRailOpenWorkers,
  liveRailPlanDone,
  liveRailWorkerFailed,
  type LiveRailTask,
  type LiveRailWork,
  type LiveRailWorker
} from './mobile-native-chat-live-rail-model'

const SLOT = 20
const ROW_PAD = spacing.lg
const TIME_WIDTH = 48
const BUTTON_WIDTH = STOP_CIRCLE_SIZE

type SheetContent = {
  onClose: () => void
  work: LiveRailWork
  stoppingTasks: ReadonlySet<string>
  stoppingAll: boolean
  /** No id stops every background task. */
  onStopTask: (taskId?: string) => void
  /** The host's own word that one Stop reaches all its background work. */
  offersStopAll: boolean
  /** Whether the host takes a Stop for one task; a nested row's stored canStop isn't enough. */
  supportsTaskStop: boolean
  onOpenWorker: ((dispatchId: string, name: string) => void) | null
}

type Props = {
  visible: boolean
  onAfterClose: () => void
  now: number
  /** The host stamps task starts on its own clock. */
  hostNow: number
  content: SheetContent
}

// BottomDrawer owns the content lifetime, including the close animation.
const SheetContext = createContext<SheetContent | null>(null)

function useRunningSheet(): SheetContent {
  const sheet = useContext(SheetContext)
  if (!sheet) {
    throw new Error('Running sheet content requires a running sheet')
  }
  return sheet
}

/** Everything running or just finished, in one sheet: the plan, each background task and each worker, every
 *  one with its time. Tasks stop here; a worker opens, and stops from its own chat on the desktop. */
export function MobileNativeChatRunningSheet(props: Props): React.JSX.Element {
  const { now, hostNow } = props
  const clock = useMemo(() => ({ now, hostNow }), [now, hostNow])
  return (
    <SheetContext.Provider value={props.content}>
      <SheetClock.Provider value={clock}>
        <BottomDrawer
          visible={props.visible}
          onClose={props.content.onClose}
          onAfterClose={props.onAfterClose}
        >
          <RunningSheetContent />
        </BottomDrawer>
      </SheetClock.Provider>
    </SheetContext.Provider>
  )
}

function RunningSheetContent(): React.JSX.Element {
  const {
    onClose,
    work,
    stoppingTasks,
    stoppingAll,
    onStopTask,
    offersStopAll,
    supportsTaskStop,
    onOpenWorker
  } = useRunningSheet()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const say = mobileBackgroundTaskSay(t)
  const failed = work.workers.filter(liveRailWorkerFailed)
  const workers = liveRailOpenWorkers(work)
  const taskRow = (task: LiveRailTask, depth: number): ReactNode[] => [
    <TaskRow
      key={task.row.id}
      task={task}
      depth={depth}
      stopping={task.stopId !== null && stoppingTasks.has(task.stopId)}
      onStopTask={onStopTask}
    />,
    ...task.row.owned.flatMap((owned) =>
      taskRow({ row: owned, stopId: backgroundTaskRowStopId(owned, supportsTaskStop) }, depth + 1)
    )
  ]
  const workerRow = (worker: LiveRailWorker) => (
    <WorkerRow key={worker.id} worker={worker} onOpenWorker={onOpenWorker} />
  )
  const plan = work.plan
  const onlyFinished = liveRailOnlyFinished(work)
  const notAllRunning = liveRailNotAllRunning(work)
  return (
    <>
      <SheetHeader
        title={
          onlyFinished
            ? t('chat.liveRail.endedTitle', 'Finished')
            : notAllRunning
              ? t('chat.liveRail.workersSection', 'Workers')
              : t('chat.liveRail.title', 'Running now')
        }
        onClose={onClose}
      />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        {failed.length ? (
          <>
            <SectionHeader first title={t('chat.liveRail.failedSection', 'Failed')} />
            <ListGroup separatorInset={ROW_PAD + SLOT + spacing.md}>
              {failed.map(workerRow)}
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
        {work.workflows.length ? (
          <>
            <SectionHeader
              first={!failed.length && !plan?.tasks.length}
              title={t('chat.liveRail.workflowsSection', 'Workflows')}
            />
            <ListGroup separatorInset={ROW_PAD + SLOT + spacing.md}>
              {work.workflows.map((workflow) => (
                <MobileNativeChatWorkflowRows
                  key={workflow.id}
                  workflow={workflow}
                  stopping={Boolean(
                    workflow.task?.stopId && stoppingTasks.has(workflow.task.stopId)
                  )}
                  onStop={onStopTask}
                />
              ))}
            </ListGroup>
          </>
        ) : null}
        {work.tasks.length || work.unlisted ? (
          <>
            <SectionHeader
              first={!failed.length && !plan?.tasks.length && !work.workflows.length}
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
            {notAllRunning && !plan?.tasks.length && !work.workflows.length ? (
              <View style={styles.gap} />
            ) : (
              <SectionHeader title={t('chat.liveRail.workersSection', 'Workers')} />
            )}
            <ListGroup separatorInset={ROW_PAD + SLOT + spacing.md}>
              {workers.map(workerRow)}
            </ListGroup>
          </>
        ) : null}
        {work.finished.length ? (
          <>
            {onlyFinished && !work.workflows.length ? null : (
              <SectionHeader title={t('chat.liveRail.endedTitle', 'Finished')} />
            )}
            <ListGroup separatorInset={ROW_PAD + SLOT + spacing.md}>
              {work.finished.flatMap((task) => taskRow(task, 0))}
            </ListGroup>
          </>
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
    </>
  )
}

function TaskRow({
  task,
  depth,
  stopping,
  onStopTask
}: {
  task: LiveRailTask
  depth: number
  stopping: boolean
  onStopTask: SheetContent['onStopTask']
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { row, stopId } = task
  // Only a stale detail needs the clock. The elapsed column reads it independently.
  const detailTime = row.detail?.kind === 'no-update' ? use(SheetClock).hostNow : row.recencyAt
  const { trail } = mobileAgentChildRowText(row, detailTime, t)
  const name = liveRailTaskName(t, task)
  return (
    <Row
      glyph={<BackgroundTaskKindIcon kind={row.kind} size={18} color={colors.textMuted} />}
      title={name}
      detail={trail || null}
      time={taskClock(row.firstObservedAt, row.settled, row.settledAt)}
      indent={depth}
      button={
        stopId === null ? null : (
          <MobileNativeChatStopCircle
            accessibilityLabel={mobileBackgroundTaskSay(t)('stopTask', { value0: name })}
            pending={stopping}
            onPress={() => stopId && onStopTask(stopId)}
          />
        )
      }
    />
  )
}

function WorkerRow({
  worker,
  onOpenWorker
}: {
  worker: LiveRailWorker
  onOpenWorker: SheetContent['onOpenWorker']
}) {
  const t = useMobileTranslation()
  const { dispatchId, name } = worker
  const failed = liveRailWorkerFailed(worker)
  return (
    <Row
      glyph={<MobileAgentIcon agentId={worker.agent ?? 'unknown'} size={18} />}
      title={liveRailWorkerName(worker)}
      detail={liveRailWorkerDetail(t, worker)}
      detailTone={worker.question ? 'amber' : failed ? 'red' : null}
      time={
        failed ? null : (
          <WorkerTime
            state={worker.state}
            startedAt={worker.startedAt}
            changedAt={worker.changedAt}
          />
        )
      }
      onPress={onOpenWorker && !worker.question ? () => onOpenWorker(dispatchId, name) : undefined}
      button={null}
    />
  )
}

/** Only a running worker's clock runs. A failed one shows no time: the host doesn't say when it stopped. */
function WorkerTime({
  state,
  startedAt,
  changedAt
}: Pick<LiveRailWorker, 'state' | 'startedAt' | 'changedAt'>): ReactNode {
  if (state === 'running') {
    return startedAt ? <ElapsedTime startedAt={startedAt} /> : null
  }
  return changedAt ? <StateAge at={changedAt} /> : null
}

/** A live task's clock runs; a finished one's stops where it settled. */
function taskClock(
  firstObservedAt: number,
  settled: boolean,
  settledAt: number | undefined
): ReactNode {
  if (firstObservedAt <= 0) {
    return null
  }
  if (!settled) {
    return <ElapsedTime startedAt={firstObservedAt} host />
  }
  return settledAt !== undefined ? liveRailClock(settledAt - firstObservedAt) : null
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
  time: ReactNode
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
      <Text
        style={styles.time}
        numberOfLines={1}
        importantForAccessibility="no"
        accessibilityElementsHidden
      >
        {time ?? ''}
      </Text>
      <View style={styles.button}>{button}</View>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  scroll: { flexGrow: 0 },
  gap: { height: spacing.lg },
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
  // A floor, not a width: a clock past an hour, or larger text, takes what it needs on one line.
  time: {
    minWidth: TIME_WIDTH,
    flexShrink: 0,
    textAlign: 'right',
    color: colors.textMuted,
    fontSize: 14,
    fontVariant: ['tabular-nums']
  },
  button: { width: BUTTON_WIDTH, alignItems: 'center' },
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
