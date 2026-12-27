import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Platform, ScrollView, StyleSheet, type ScrollViewInstance } from 'react-native'
import type { AgentChildRowModel } from '../../../../../../src/shared/agent-status/presentation/agent-child-row-model'
import {
  backgroundTaskRowStopId,
  buildBackgroundTaskGroups,
  buildBackgroundTaskGroupsFromViews
} from '../../../../../../src/shared/agent-status/presentation/background-tasks/background-task-roster'
import {
  finishedWorkCounts,
  workflowRunFailureCount,
  workflowRunReason,
  workflowRunView
} from '../../../../../../src/shared/agent-status/presentation/workflow-run-view'
import type { StructuredSessionBackgroundTasksView } from '../../../../../../src/shared/agent-session/view/structured-session-background-tasks-view'
import type { AgentChildWorkView } from '../../../../../../src/shared/agent-status/child-work/agent-status-child-work-view'
import {
  compareWorkerDockEntries,
  workerDockClearable,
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
import { COMPOSER_INSET_TOP } from '../../composer/field/mobile-native-chat-composer-styles'
import { MobileNativeChatQueueAbovePromptContext } from '../../lower-region/mobile-native-chat-lower-region-context'
import {
  nativeChatFontScale,
  useNativeChatTextSettings
} from '../../preferences/native-chat-text-settings'
import { MobileAgentMessageOpenContext } from '../../transcript/agent-messages/mobile-agent-message-context'
import { dispatchOpener } from '../prompts/MobileNativeChatWorkerApproval'
import type { MobileWorkerApproval } from '../prompts/use-mobile-worker-approvals'
import type { MobileWorkerDockClear } from '../tasks/use-mobile-worker-dock-clear'
import { mobileBackgroundTaskSay } from '../tasks/mobile-background-task-copy'
import { useMobileBackgroundTaskStops } from '../tasks/use-mobile-background-task-stops'
import type { MobileStructuredBackgroundTasks } from '../tasks/use-mobile-structured-background-tasks'
import {
  liveRailClock,
  liveRailPillLabel,
  liveRailPillWords,
  liveRailTaskName,
  liveRailWorkerDetail
} from './mobile-native-chat-live-rail-copy'
import {
  liveRailLoneStop,
  liveRailPills,
  liveRailPlanDone,
  liveRailWorkerFailed,
  type LiveRailPill,
  type LiveRailTask,
  type LiveRailWork,
  type LiveRailWorker,
  type LiveRailWorkflow
} from './mobile-native-chat-live-rail-model'
import { MobileNativeChatLivePill, type LivePillStop } from './MobileNativeChatLivePill'
import { MobileNativeChatRunningSheet } from './MobileNativeChatRunningSheet'
import { MobileNativeChatLiveSheetContext } from './mobile-native-chat-live-sheet-context'

type Props = {
  taskList: NativeChatTaskList | null
  backgroundTasks: MobileStructuredBackgroundTasks | null
  workerDock: readonly WorkerDockEntry[]
  /** Open worker approvals: their workers read as waiting on you. */
  workerApprovals: readonly MobileWorkerApproval[]
  clearWorkerDock: MobileWorkerDockClear | null
}

const NO_TASKS: readonly LiveRailTask[] = []
const NO_IDS: ReadonlySet<string> = new Set()
const NO_WORKFLOWS: readonly LiveRailWorkflow[] = []

/** What runs past the agent's turn, above the composer: one pill per kind of work, each with its
 *  time; the only pill fills the row and carries Stop; any pill opens the Running sheet. */
function MobileNativeChatLiveRailImpl(props: Props): React.JSX.Element {
  // Stops belong to a chat's background tasks; a chat without them gets a rail without that hook.
  return props.backgroundTasks ? (
    <WithTaskStops {...props} backgroundTasks={props.backgroundTasks} />
  ) : (
    <Rail
      {...props}
      tasks={NO_TASKS}
      finished={NO_TASKS}
      workflows={NO_WORKFLOWS}
      unlisted={false}
      hostClockOffsetMs={0}
      stops={null}
    />
  )
}

export const MobileNativeChatLiveRail = memo(MobileNativeChatLiveRailImpl)

type TaskStops = ReturnType<typeof useMobileBackgroundTaskStops> & {
  offersStopAll: boolean
  supportsStop: boolean
}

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
    // Only what still runs: finished work is the transcript's to tell, though its live children stay.
    return groups
      .flatMap((group) => group.tasks.flatMap((entry) => stillRunning(entry.row)))
      .map((row) => ({ row, stopId: backgroundTaskRowStopId(row, view.supportsStop) }))
  }, [view, rowContext, say])
  const workflows = useMemo(
    () => workflowRuns(view.show ? (view.children ?? []) : [], view, tasks, t),
    [view, tasks, t]
  )
  const finished = useMemo((): readonly LiveRailTask[] => {
    const agents = view.finishedRuns?.filter((each) => !each.workflow)
    return agents?.length
      ? buildBackgroundTaskGroupsFromViews(agents, rowContext).flatMap((group) =>
          group.tasks.map(({ row }) => ({ row, stopId: null }))
        )
      : NO_TASKS
  }, [view.finishedRuns, rowContext])
  const listed = useMemo(() => {
    const inTree = new Set(workflows.map((workflow) => workflow.id))
    return tasks.filter((task) => !inTree.has(task.row.id))
  }, [tasks, workflows])
  return (
    <Rail
      {...props}
      tasks={listed}
      finished={finished}
      workflows={workflows}
      unlisted={view.show && view.incomplete}
      hostClockOffsetMs={rowContext.hostClockOffsetMs}
      stops={{ ...stops, offersStopAll: view.offersStopAll, supportsStop: view.supportsStop }}
    />
  )
}

function Rail({
  taskList,
  workerDock,
  workerApprovals,
  clearWorkerDock,
  tasks,
  finished,
  workflows,
  unlisted,
  hostClockOffsetMs,
  stops
}: Props & {
  tasks: readonly LiveRailTask[]
  finished: readonly LiveRailTask[]
  workflows: readonly LiveRailWorkflow[]
  unlisted: boolean
  hostClockOffsetMs: number
  stops: TaskStops | null
}): React.JSX.Element {
  const t = useMobileTranslation()
  const fontScale = nativeChatFontScale(useNativeChatTextSettings().size)
  const openSender = useContext(MobileAgentMessageOpenContext)
  const shared = useContext(MobileNativeChatLiveSheetContext)
  const abovePrompt = useContext(MobileNativeChatQueueAbovePromptContext)
  const [localOpen, setLocalOpen] = useState(false)
  const open = shared?.open ?? localOpen
  const setOpen = shared?.setOpen ?? setLocalOpen
  // A worker opens once the sheet is gone.
  const afterClose = useRef<(() => void) | null>(null)
  const scrollRef = useRef<ScrollViewInstance>(null)
  const workers = useMemo(
    () => withApprovals(workerDock, workerApprovals),
    [workerDock, workerApprovals]
  )
  const work: LiveRailWork = useMemo(
    () => ({ tasks, finished, workflows, unlisted, workers, plan: taskList }),
    [tasks, finished, workflows, unlisted, workers, taskList]
  )
  const pills = useMemo(() => liveRailPills(work), [work])
  const [clearingFailed, setClearingFailed] = useState(false)
  // Shown in the sheet, which covers the composer's error banner.
  const [clearError, setClearError] = useState<string | null>(null)
  const failedWorkers = workers.filter(liveRailWorkerFailed)
  const clearFailed =
    clearWorkerDock && failedWorkers.some(workerDockClearable)
      ? {
          pending: clearingFailed,
          error: clearError,
          onPress: () => {
            if (clearingFailed) {
              return
            }
            setClearingFailed(true)
            setClearError(null)
            // The dock's next snapshot drops the cleared rows.
            void clearWorkerDock(failedWorkers).then((error) => {
              setClearError(error)
              setClearingFailed(false)
            })
          }
        }
      : null
  const ticks = open || pills.some((pill) => pill.startedAt !== null)
  const now = useNow(1_000, ticks)
  const hostNow = now - hostClockOffsetMs
  const empty = pills.length === 0
  // Pills that join a shown rail fade in; the rail's first ones arrive with its own ease.
  const [animate, setAnimate] = useState(false)
  useEffect(() => setAnimate(!empty), [empty])
  // The last work leaving closes the sheet, so new work never reopens it on its own.
  useEffect(() => {
    if (open && empty) {
      setOpen(false)
    }
  }, [open, empty, setOpen])
  const planStep = taskList ? currentStep(taskList) : null
  const lone = pills.length === 1 && pills[0].lone
  // Reset any horizontal offset left from a scrolled multi-pill row before locking scroll.
  useEffect(() => {
    if (lone) {
      scrollRef.current?.scrollTo({ x: 0, animated: false })
    }
  }, [lone])
  const rail = pills.length ? (
    // Scrolls sideways when the pills outgrow the row; a page's tab swipe yields to a row that scrolls.
    <ScrollView
      ref={scrollRef}
      horizontal
      scrollEnabled={Platform.OS === 'web' || !lone}
      showsHorizontalScrollIndicator={false}
      style={[styles.rail, abovePrompt && styles.railAbovePrompt]}
      contentContainerStyle={[styles.railContent, lone && styles.railContentLone]}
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
            stop={loneStop(t, pill, stops)}
            accessibilityLabel={[liveRailPillLabel(t, pill, { planStep, tasks }), time]
              .filter(Boolean)
              .join(', ')}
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
        onAfterClose={() => {
          const next = afterClose.current
          afterClose.current = null
          next?.()
        }}
        now={now}
        hostNow={hostNow}
        content={{
          onClose: () => setOpen(false),
          work,
          stoppingTasks: stops?.stopping.taskIds ?? NO_IDS,
          stoppingAll: stops?.stopping.all ?? false,
          onStopTask: (taskId) => stops?.onStop(taskId),
          offersStopAll: stops?.offersStopAll ?? false,
          supportsTaskStop: stops?.supportsStop ?? false,
          clearFailed,
          onOpenWorker: (dispatchId, name) => {
            const opener = dispatchOpener(openSender, dispatchId, name)
            if (opener) {
              afterClose.current = opener
              setOpen(false)
            }
          }
        }}
      />
    </>
  )
}

/** Runs that carry a progress snapshot: the running ones keep their task row's Stop. */
function workflowRuns(
  running: readonly AgentChildWorkView[],
  { finishedRuns = [], lastSendAt }: StructuredSessionBackgroundTasksView,
  tasks: readonly LiveRailTask[],
  t: Translate
): LiveRailWorkflow[] {
  const rows = new Map(tasks.map((task) => [task.row.id, task]))
  return [...running, ...finishedRuns].flatMap((view) => {
    const task = rows.get(view.id) ?? null
    // A running row that can no longer vouch for its run takes the tree's marks with it.
    const run = workflowRunView(view, { unverifiable: task?.row.displayState === 'unverifiable' })
    const ended = view.membership === 'settled'
    const finished = run && ended ? finishedWorkCounts(view, run, lastSendAt) : null
    return run
      ? [
          {
            id: view.id,
            title: view.description ?? view.name ?? t('chat.liveRail.workflow', 'Workflow'),
            run,
            error:
              run.state === 'failed' && view.lastMessage
                ? workflowRunReason(view.lastMessage)
                : null,
            startedAt: view.firstObservedAt,
            waiting: task?.row.displayState === 'waiting',
            ended,
            done: finished?.done ?? 0,
            failures: finished ? finished.failed : workflowRunFailureCount(run),
            task
          }
        ]
      : []
  })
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

function stillRunning(row: AgentChildRowModel): AgentChildRowModel[] {
  return row.settled ? row.owned.flatMap(stillRunning) : [row]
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
  return liveRailClock(
    (pill.kind === 'tasks' || pill.kind === 'workflows' ? hostNow : now) - pill.startedAt
  )
}

function loneDetail(t: Translate, pill: LiveRailPill, hostNow: number): string | null {
  if (pill.task && pill.kind === 'tasks') {
    return mobileAgentChildRowText(pill.task.row, hostNow, t).trail || null
  }
  if (pill.worker && pill.kind !== 'needs-you') {
    return liveRailWorkerDetail(t, pill.worker)
  }
  return null
}

function loneStop(t: Translate, pill: LiveRailPill, stops: TaskStops | null): LivePillStop | null {
  const target = liveRailLoneStop(pill)
  if (target && stops && target.task.stopId) {
    const id = target.task.stopId
    return {
      accessibilityLabel: mobileBackgroundTaskSay(t)('stopTask', {
        value0: liveRailTaskName(t, target.task)
      }),
      pending: stops.stopping.taskIds.has(id),
      onPress: () => stops.onStop(id)
    }
  }
  return null
}

const styles = StyleSheet.create({
  // Edge to edge, so pills scroll out under the screen's edge; with the composer's 6 pt inset, 8 pt above it.
  rail: {
    flexGrow: 0,
    marginTop: spacing.xs,
    marginBottom: spacing.sm - COMPOSER_INSET_TOP
  },
  // Prompt cards carry no top inset of their own, so give the rail the full 8 pt gap above them.
  railAbovePrompt: {
    marginBottom: spacing.sm
  },
  // Starts and ends on the composer's 16 pt edges; a lone pill grows to fill the row.
  railContent: {
    flexGrow: 1,
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg
  },
  // Gives the horizontal ScrollView's content view a definite width so a lone pill truncates instead of widening the row.
  railContentLone: {
    width: '100%'
  }
})
