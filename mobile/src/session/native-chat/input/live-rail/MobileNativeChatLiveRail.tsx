import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ScrollView, StyleSheet } from 'react-native'
import {
  backgroundTaskRowStopId,
  buildBackgroundTaskGroups,
  buildBackgroundTaskGroupsFromViews
} from '../../../../../../src/shared/agent-status/presentation/background-tasks/background-task-roster'
import {
  compareWorkerDockEntries,
  type WorkerDockEntry
} from '../../../../../../src/shared/orchestration/dock/worker-dock'
import {
  nativeChatTaskLabel,
  type NativeChatTaskList
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import { Presence } from '../../../../components/motion/AutoHeight'
import { useNow } from '../../../../hooks/use-now'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { mobileAgentChildRowText } from '../../../../worktree/agent-lineage/mobile-agent-child-row-text'
import {
  nativeChatFontScale,
  useNativeChatTextSettings
} from '../../preferences/native-chat-text-settings'
import { MobileAgentMessageOpenContext } from '../../transcript/agent-messages/mobile-agent-message-context'
import { dispatchOpener } from '../prompts/MobileNativeChatWorkerApproval'
import type { MobileWorkerApproval } from '../prompts/use-mobile-worker-approvals'
import { mobileBackgroundTaskSay } from '../tasks/mobile-background-task-copy'
import { useMobileBackgroundTaskStops } from '../tasks/use-mobile-background-task-stops'
import type { MobileStructuredBackgroundTasks } from '../tasks/use-mobile-structured-background-tasks'
import {
  liveRailClock,
  liveRailPillWords,
  liveRailTaskName,
  liveRailWorkerDetail,
  liveRailWorkerName
} from './mobile-native-chat-live-rail-copy'
import {
  liveRailLoneStop,
  liveRailPills,
  liveRailPlanDone,
  type LiveRailPill,
  type LiveRailTask,
  type LiveRailWork,
  type LiveRailWorker
} from './mobile-native-chat-live-rail-model'
import { MobileNativeChatLivePill, type LivePillStop } from './MobileNativeChatLivePill'
import { MobileNativeChatRunningSheet } from './MobileNativeChatRunningSheet'
import { MobileNativeChatLiveSheetContext } from './mobile-native-chat-live-sheet-context'
import type { MobileWorkerDockActions } from './use-mobile-worker-dock-actions'

type Props = {
  taskList: NativeChatTaskList | null
  backgroundTasks: MobileStructuredBackgroundTasks | null
  workerDock: readonly WorkerDockEntry[]
  /** Open worker approvals: their workers read as waiting on you. */
  workerApprovals: readonly MobileWorkerApproval[]
  workerActions: MobileWorkerDockActions | null
}

const NO_TASKS: readonly LiveRailTask[] = []
const NO_IDS: ReadonlySet<string> = new Set()

/** What runs past the agent's turn, above the composer: one pill per kind of work, each with its
 *  time; the only pill fills the row and carries Stop; any pill opens the Running sheet. */
function MobileNativeChatLiveRailImpl(props: Props): React.JSX.Element {
  // Stops belong to a chat's background tasks; a chat without them gets a rail without that hook.
  return props.backgroundTasks ? (
    <WithTaskStops {...props} backgroundTasks={props.backgroundTasks} />
  ) : (
    <Rail {...props} tasks={NO_TASKS} unlisted={false} hostClockOffsetMs={0} stops={null} />
  )
}

export const MobileNativeChatLiveRail = memo(MobileNativeChatLiveRailImpl)

type TaskStops = ReturnType<typeof useMobileBackgroundTaskStops> & { offersStopAll: boolean }

function WithTaskStops(props: Props & { backgroundTasks: MobileStructuredBackgroundTasks }) {
  const t = useMobileTranslation()
  const say = useMemo(() => mobileBackgroundTaskSay(t), [t])
  const { view, rowContext } = props.backgroundTasks
  const stops = useMobileBackgroundTaskStops(props.backgroundTasks)
  const tasks = useMemo((): readonly LiveRailTask[] => {
    if (!view.show) {
      return NO_TASKS
    }
    const groups =
      view.children !== undefined
        ? buildBackgroundTaskGroupsFromViews(view.children, rowContext)
        : buildBackgroundTaskGroups(view.tasks, view.settledTasks, say)
    // Only what still runs: finished work is the transcript's to tell.
    return groups.flatMap((group) =>
      group.tasks
        .filter((entry) => !entry.row.settled)
        .map((entry) => ({
          row: entry.row,
          stopId: backgroundTaskRowStopId(entry.row, view.supportsStop)
        }))
    )
  }, [view, rowContext, say])
  return (
    <Rail
      {...props}
      tasks={tasks}
      unlisted={view.show && view.incomplete}
      hostClockOffsetMs={rowContext.hostClockOffsetMs}
      stops={{ ...stops, offersStopAll: view.offersStopAll }}
    />
  )
}

function Rail({
  taskList,
  workerDock,
  workerApprovals,
  workerActions,
  tasks,
  unlisted,
  hostClockOffsetMs,
  stops
}: Props & {
  tasks: readonly LiveRailTask[]
  unlisted: boolean
  hostClockOffsetMs: number
  stops: TaskStops | null
}): React.JSX.Element {
  const t = useMobileTranslation()
  const fontScale = nativeChatFontScale(useNativeChatTextSettings().size)
  const openSender = useContext(MobileAgentMessageOpenContext)
  const shared = useContext(MobileNativeChatLiveSheetContext)
  const [localOpen, setLocalOpen] = useState(false)
  const open = shared?.open ?? localOpen
  const setOpen = shared?.setOpen ?? setLocalOpen
  // A worker opens once the sheet is gone.
  const afterClose = useRef<(() => void) | null>(null)
  const workers = useMemo(
    () => withApprovals(workerDock, workerApprovals),
    [workerDock, workerApprovals]
  )
  const work: LiveRailWork = useMemo(
    () => ({ tasks, unlisted, workers, plan: taskList }),
    [tasks, unlisted, workers, taskList]
  )
  const pills = liveRailPills(work)
  const ticks = open || pills.some((pill) => pill.startedAt !== null)
  const now = useNow(1_000, ticks)
  const hostNow = now - hostClockOffsetMs
  // Pills that join a shown rail fade in; the rail's first ones arrive with its own ease.
  const shownBefore = useRef(false)
  const animate = shownBefore.current
  shownBefore.current = pills.length > 0
  const empty = pills.length === 0
  // The last work leaving closes the sheet, so new work never reopens it on its own.
  useEffect(() => {
    if (open && empty) {
      setOpen(false)
    }
  }, [open, empty, setOpen])
  const planStep = taskList ? currentStep(taskList) : null
  const rail = pills.length ? (
    // Scrolls sideways when the pills outgrow the row; a page's tab swipe yields to a row that scrolls.
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.rail}
      contentContainerStyle={styles.railContent}
      testID="live-rail"
    >
      {pills.map((pill) => {
        const words = liveRailPillWords(t, pill, { planStep, tasks })
        const time = pillTime(pill, now, hostNow, taskList)
        return (
          <MobileNativeChatLivePill
            key={pill.kind}
            pill={pill}
            words={words}
            detail={pill.lone ? loneDetail(t, pill, hostNow) : null}
            time={time}
            stop={loneStop(t, pill, stops, workerActions)}
            accessibilityLabel={[words, time].filter(Boolean).join(', ')}
            fontScale={fontScale}
            animate={animate}
            onOpen={() => setOpen(true)}
          />
        )
      })}
    </ScrollView>
  ) : null
  return (
    <>
      <Presence>{rail}</Presence>
      <MobileNativeChatRunningSheet
        visible={open}
        onClose={() => setOpen(false)}
        onAfterClose={() => {
          const next = afterClose.current
          afterClose.current = null
          next?.()
        }}
        work={work}
        now={now}
        hostNow={hostNow}
        stoppingTasks={stops?.stopping.taskIds ?? NO_IDS}
        stoppingAll={stops?.stopping.all ?? false}
        onStopTask={(taskId) => stops?.onStop(taskId)}
        offersStopAll={stops?.offersStopAll ?? false}
        workerActions={workerActions}
        onOpenWorker={(worker) => {
          const opener = dispatchOpener(openSender, worker.dispatchId, worker.name)
          if (opener) {
            afterClose.current = opener
            setOpen(false)
          }
        }}
      />
    </>
  )
}

/** As the desktop's dock: a settled or stopping worker never reads as waiting on you. */
function withApprovals(
  rows: readonly WorkerDockEntry[],
  approvals: readonly MobileWorkerApproval[]
): LiveRailWorker[] {
  const asking = new Map(approvals.map((entry) => [entry.approval.worker.dispatchId, entry]))
  return rows
    .map((row): LiveRailWorker => {
      const settled =
        row.state === 'failed' ||
        row.state === 'saving' ||
        (row.state === 'unexpected' && Boolean(row.settlement))
      const prompt = settled || row.state === 'stopping' ? undefined : asking.get(row.dispatchId)
      return prompt
        ? {
            ...row,
            state: 'needs-you',
            changedAt: Date.parse(prompt.askedAt ?? prompt.at),
            question: prompt.approval.summary.title
          }
        : row
    })
    .sort(compareWorkerDockEntries)
}

function currentStep(list: NativeChatTaskList): string | null {
  const task =
    list.tasks.find((each) => each.status === 'in_progress') ??
    list.tasks.find((each) => each.status !== 'completed')
  return task ? nativeChatTaskLabel(task) : null
}

function pillTime(
  pill: LiveRailPill,
  now: number,
  hostNow: number,
  plan: NativeChatTaskList | null
): string | null {
  if (pill.kind === 'plan' && plan) {
    return `${liveRailPlanDone(plan)}/${plan.tasks.length}`
  }
  if (pill.startedAt === null) {
    return null
  }
  // Task starts are host-stamped; worker starts are read as the dock does, on this clock.
  return liveRailClock((pill.kind === 'tasks' ? hostNow : now) - pill.startedAt)
}

function loneDetail(t: Translate, pill: LiveRailPill, hostNow: number): string | null {
  if (pill.task) {
    return mobileAgentChildRowText(pill.task.row, hostNow, t).trail || null
  }
  if (pill.worker && pill.kind !== 'needs-you') {
    return liveRailWorkerDetail(t, pill.worker)
  }
  return null
}

function loneStop(
  t: Translate,
  pill: LiveRailPill,
  stops: TaskStops | null,
  workerActions: MobileWorkerDockActions | null
): LivePillStop | null {
  const target = liveRailLoneStop(pill)
  if (target && 'task' in target && stops && target.task.stopId) {
    const id = target.task.stopId
    return {
      accessibilityLabel: mobileBackgroundTaskSay(t)('stopTask', {
        value0: liveRailTaskName(t, target.task)
      }),
      pending: stops.stopping.taskIds.has(id),
      onPress: () => stops.onStop(id)
    }
  }
  if (target && 'worker' in target && workerActions) {
    const { dispatchId } = target.worker
    return {
      accessibilityLabel: t('chat.liveRail.stopWorker', 'Stop {{value0}}', {
        value0: liveRailWorkerName(target.worker)
      }),
      pending: workerActions.pending.has(dispatchId),
      onPress: () => workerActions.stop(dispatchId)
    }
  }
  return null
}

const styles = StyleSheet.create({
  // Edge to edge, so pills scroll out under the screen's edge; with the composer's 6 pt inset, 8 pt above it.
  rail: {
    flexGrow: 0,
    marginTop: spacing.xs,
    marginBottom: 2
  },
  // Starts and ends on the composer's 16 pt edges; a lone pill grows to fill the row.
  railContent: {
    flexGrow: 1,
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg
  }
})
