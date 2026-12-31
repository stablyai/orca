import type { AgentTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import {
  isOrchestrationRunActive,
  isOrchestrationTaskSettled,
  type BotGroupOrchestrationReasonCode,
  type BotGroupOrchestrationRun,
  type BotGroupOrchestrationStage,
  type BotGroupOrchestrationStep,
  type BotGroupOrchestrationTask,
  type BotGroupOrchestrationTaskStatus
} from '#shared/bots/groups/bot-group-orchestration'
import type { BotGroup, BotGroupMessage, BotGroupTurn } from '#shared/bots/groups/bot-group'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { errorMessage } from '#shared/errors/error-message'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { deliverTurn } from './bot-group-delivery'
import { quotedWords } from './bot-group-late-answer'
import { rootOf } from './bot-group-mail-root'
import {
  findOrchestrationTaskLocation,
  isOrchestratedGroupTurn,
  resolvePlannedOrchestrationRun
} from './bot-group-orchestration-plan'
import type { BotGroupRuntime } from './bot-group-runtime'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { retryBotGroupWrite } from './bot-group-write-retry'

export {
  cancelOrchestrationRunByMessageId,
  cancelRoomOrchestrations,
  isOrchestratedGroupTurn
} from './bot-group-orchestration-plan'

type GroupMemberReply = { full: string; text: string }

function outcomeToTaskStatus(
  outcome: AgentTurnOutcome | 'error' | 'stopped'
): BotGroupOrchestrationTaskStatus {
  if (outcome === 'success') {
    return 'completed'
  }
  if (outcome === 'cancellation' || outcome === 'interruption' || outcome === 'stopped') {
    return 'stopped'
  }
  return 'failed'
}

function settleStageStatus(
  tasks: readonly BotGroupOrchestrationTask[]
): BotGroupOrchestrationStage['status'] {
  if (tasks.some((task) => task.status === 'completed')) {
    return 'completed'
  }
  if (tasks.some((task) => task.status === 'failed')) {
    return 'failed'
  }
  return 'stopped'
}

function resolveFinishedOrchestrationStatus(
  stages: readonly BotGroupOrchestrationStage[]
): 'completed' | 'failed' | 'stopped' {
  const last = stages.at(-1)
  if (last?.kind === 'synthesize' && last.status === 'failed') {
    return 'failed'
  }
  if (stages.some((stage) => stage.status === 'completed')) {
    return 'completed'
  }
  if (stages.some((stage) => stage.status === 'failed')) {
    return 'failed'
  }
  return 'stopped'
}

function isMemberActiveForRoot(room: BotGroup, botId: string, rootSequence: number): boolean {
  return room.members.some(
    (member) => member.botId === botId && (member.stoppedThroughSequence ?? 0) < rootSequence
  )
}

function priorParentOperationIds(run: BotGroupOrchestrationRun, stageIndex: number): string[] {
  if (stageIndex <= 0) {
    return run.planOperationId ? [run.planOperationId] : []
  }
  const previous = run.stages[stageIndex - 1]
  const ops = previous?.tasks
    .map((task) => task.operationId)
    .filter((id): id is string => Boolean(id))
  return ops && ops.length > 0 ? ops : run.planOperationId ? [run.planOperationId] : []
}

async function dispatchNextRunnableStage(params: {
  groups: BotGroupRuntime
  root: BotGroupMessage
  run: BotGroupOrchestrationRun
  startStageIndex: number
  isCurrent: () => boolean
}): Promise<BotGroupMessage[]> {
  const { groups, root, isCurrent } = params
  let run = params.run
  const { groupId, threadId } = root
  const rootSequence = root.sequence
  const room = groups.store.room(groupId, threadId)
  const bots = groups.runtime.parts.bots.records.list()

  for (let stageIndex = params.startStageIndex; stageIndex < run.stages.length; stageIndex += 1) {
    const stage = run.stages[stageIndex]
    const runnableIds: string[] = []
    const preparedTasks: BotGroupOrchestrationTask[] = stage.tasks.map((task) => {
      const bot = bots.find((candidate) => candidate.id === task.botId && !candidate.paused)
      const active = bot !== undefined && isMemberActiveForRoot(room, task.botId, rootSequence)
      if (!active) {
        return {
          ...task,
          status: 'skipped',
          errorCode: 'botUnavailable' as const
        }
      }
      runnableIds.push(task.botId)
      return task
    })

    if (runnableIds.length === 0) {
      const stages = run.stages.map((entry, idx) =>
        idx === stageIndex ? { ...entry, status: 'stopped' as const, tasks: preparedTasks } : entry
      )
      run = { ...run, activeStageIndex: stageIndex, stages }
      continue
    }

    const { turns, contexts } = await reserveGroupTurns(
      groups,
      room,
      threadId,
      bots,
      runnableIds,
      undefined,
      isCurrent
    )
    if (!isCurrent()) {
      return []
    }
    const turnByBot = new Map(turns.map((turn) => [turn.botId, turn]))
    const parentOperationIds = priorParentOperationIds(run, stageIndex)
    const stageLines: {
      turn: BotGroupTurn
      lineId: string
      step: BotGroupOrchestrationStep
    }[] = []
    const updatedTasks: BotGroupOrchestrationTask[] = preparedTasks.map((task, taskIndex) => {
      if (task.status !== 'pending') {
        return task
      }
      const reservedTurn = turnByBot.get(task.botId)
      if (!reservedTurn) {
        return { ...task, status: 'skipped', errorCode: 'reservationUnavailable' as const }
      }
      const lineId = `orch:${root.id}:s${stageIndex}:${taskIndex}:${task.botId}`
      const step: BotGroupOrchestrationStep = {
        role: stage.kind === 'synthesize' ? 'synthesize' : 'task',
        stageIndex,
        stageCount: run.stages.length,
        stageTitle: stage.title,
        instruction: task.instruction,
        parallelCount: runnableIds.length
      }
      stageLines.push({ turn: reservedTurn, lineId, step })
      return {
        ...task,
        status: 'running',
        operationId: reservedTurn.operationId,
        messageId: lineId
      }
    })

    if (stageLines.length === 0) {
      const stages = run.stages.map((entry, idx) =>
        idx === stageIndex ? { ...entry, status: 'stopped' as const, tasks: updatedTasks } : entry
      )
      run = { ...run, activeStageIndex: stageIndex, stages }
      continue
    }

    const updatedRun: BotGroupOrchestrationRun = {
      ...run,
      status: 'running',
      activeStageIndex: stageIndex,
      stages: run.stages.map((entry, idx) =>
        idx === stageIndex ? { ...entry, status: 'running', tasks: updatedTasks } : entry
      )
    }
    const stored: BotGroupMessage[] = []
    groups.store.transaction(() => {
      const freshRoot = groups.store.message(root.id)
      if (!freshRoot || !isOrchestrationRunActive(freshRoot.orchestration)) {
        return
      }
      groups.store.update({
        ...freshRoot,
        orchestration: updatedRun
      })
      for (const { turn, lineId, step } of stageLines) {
        stored.push(
          groups.store.append(
            {
              id: lineId,
              groupId,
              ...(threadId ? { threadId } : {}),
              rootRequestId: root.id,
              rootSequence,
              serves: {
                id: root.id,
                text: quotedWords(root.text)
              },
              author: {
                kind: 'bot',
                id: run.coordinatorBotId ?? turn.botId,
                name: run.coordinatorBotName ?? turn.botName
              },
              text:
                step.role === 'synthesize'
                  ? `${turn.botName} synthesizing results`
                  : `Stage ${stageIndex + 1}/${run.stages.length} (${stage.title}): ${turn.botName}`,
              createdAt: Date.now(),
              requester:
                run.coordinatorBotId &&
                run.coordinatorBotName &&
                run.coordinatorBotId !== turn.botId
                  ? { id: run.coordinatorBotId, name: run.coordinatorBotName }
                  : undefined,
              parentOperationIds,
              orchestrationStep: step,
              turns: [turn]
            },
            contexts
          )
        )
      }
    })
    groups.changed(groupId)
    return stored
  }

  const finishedRun: BotGroupOrchestrationRun = {
    ...run,
    status: resolveFinishedOrchestrationStatus(run.stages)
  }
  const freshRoot = groups.store.message(root.id)
  if (freshRoot) {
    groups.store.update({ ...freshRoot, orchestration: finishedRun })
    groups.changed(groupId)
  }
  return []
}

async function settlePlanningTurn(params: {
  groups: BotGroupRuntime
  root: BotGroupMessage
  run: BotGroupOrchestrationRun
  turn: Pick<BotGroupTurn, 'operationId' | 'botId' | 'botName'>
  outcome: AgentTurnOutcome | 'error' | 'stopped'
  reply: GroupMemberReply | null
  isCurrent: () => boolean
  errorText?: string
  reasonCode?: BotGroupOrchestrationReasonCode
}): Promise<BotGroupMessage[]> {
  const { groups, root, run, turn, outcome, reply, isCurrent, errorText, reasonCode } = params
  const taskStatus = outcomeToTaskStatus(outcome)
  if (taskStatus !== 'completed') {
    const defaultCode: BotGroupOrchestrationReasonCode =
      taskStatus === 'stopped' ? 'stoppedDuringPlanning' : 'planningFailed'
    groups.store.update({
      ...root,
      orchestration: {
        ...run,
        status: taskStatus === 'stopped' ? 'stopped' : 'failed',
        ...(errorText
          ? { summary: sliceAtCodeUnitLimit(errorText, 500) }
          : { summaryCode: reasonCode ?? defaultCode })
      }
    })
    groups.changed(root.groupId)
    return []
  }
  const resolved = await resolvePlannedOrchestrationRun({
    groups,
    root,
    run,
    coordinatorBotId: turn.botId,
    replyFull: reply?.full ?? ''
  })
  if (resolved.kind === 'completed') {
    groups.store.update({ ...root, orchestration: resolved.run })
    groups.changed(root.groupId)
    return []
  }
  return dispatchNextRunnableStage({
    groups,
    root,
    run: resolved.run,
    startStageIndex: 0,
    isCurrent
  })
}

async function settleStageTaskTurn(params: {
  groups: BotGroupRuntime
  root: BotGroupMessage
  run: BotGroupOrchestrationRun
  turn: Pick<BotGroupTurn, 'operationId' | 'botId' | 'botName'>
  outcome: AgentTurnOutcome | 'error' | 'stopped'
  isCurrent: () => boolean
  errorText?: string
  reasonCode?: BotGroupOrchestrationReasonCode
}): Promise<BotGroupMessage[]> {
  const { groups, root, run, turn, outcome, isCurrent, errorText, reasonCode } = params
  const location = findOrchestrationTaskLocation(run, turn.operationId)
  if (!location || isOrchestrationTaskSettled(location.task.status)) {
    return []
  }
  const nextStatus = outcomeToTaskStatus(outcome)
  const nextError = errorText ? sliceAtCodeUnitLimit(errorText, 500) : undefined
  const nextErrorCode: BotGroupOrchestrationReasonCode | undefined =
    reasonCode ?? (!nextError && nextStatus === 'failed' ? 'turnFailed' : undefined)
  const updatedTasks = location.stage.tasks.map((task, idx) =>
    idx === location.taskIndex
      ? {
          ...task,
          status: nextStatus,
          ...(nextError ? { error: nextError } : {}),
          ...(nextErrorCode ? { errorCode: nextErrorCode } : {})
        }
      : task
  )
  const stageSettled = updatedTasks.every((task) => isOrchestrationTaskSettled(task.status))
  const updatedStage: BotGroupOrchestrationStage = {
    ...location.stage,
    status: stageSettled ? settleStageStatus(updatedTasks) : location.stage.status,
    tasks: updatedTasks
  }
  const updatedStages = run.stages.map((stage, idx) =>
    idx === location.stageIndex ? updatedStage : stage
  )
  const updatedRun: BotGroupOrchestrationRun = { ...run, stages: updatedStages }

  if (!stageSettled || location.stageIndex !== run.activeStageIndex) {
    groups.store.update({ ...root, orchestration: updatedRun })
    groups.changed(root.groupId)
    return []
  }
  const hadFailure = updatedTasks.some((t) => t.status === 'failed' || t.status === 'stopped')
  if (run.onTaskFailure === 'stop' && hadFailure) {
    const stoppedStages = updatedStages.map((stage, idx) =>
      idx > location.stageIndex
        ? {
            ...stage,
            status: 'stopped' as const,
            tasks: stage.tasks.map((task) => ({ ...task, status: 'stopped' as const }))
          }
        : stage
    )
    groups.store.update({
      ...root,
      orchestration: {
        ...updatedRun,
        status: updatedStage.status === 'stopped' ? 'stopped' : 'failed',
        stages: stoppedStages
      }
    })
    groups.changed(root.groupId)
    return []
  }
  const nextStageIndex = location.stageIndex + 1
  if (nextStageIndex >= updatedStages.length) {
    groups.store.update({
      ...root,
      orchestration: { ...updatedRun, status: resolveFinishedOrchestrationStatus(updatedStages) }
    })
    groups.changed(root.groupId)
    return []
  }
  return dispatchNextRunnableStage({
    groups,
    root,
    run: updatedRun,
    startStageIndex: nextStageIndex,
    isCurrent
  })
}

/** Advances an orchestrated run when a planning, worker, or synthesis turn settles. */
export async function advanceGroupOrchestration(
  groups: BotGroupRuntime,
  messageId: string,
  turn: Pick<BotGroupTurn, 'operationId' | 'botId' | 'botName'>,
  outcome: AgentTurnOutcome | 'error' | 'stopped',
  reply: GroupMemberReply | null,
  isCurrent: () => boolean,
  detail?: { errorText?: string; reasonCode?: BotGroupOrchestrationReasonCode }
): Promise<void> {
  const { errorText, reasonCode } = detail ?? {}
  const source = await retryBotGroupWrite(groups, () => groups.store.message(messageId))
  if (!source || !isCurrent()) {
    return
  }
  const { rootRequestId } = rootOf(source)
  const { groupId } = source

  const linesToDeliver =
    (await runKeyedSerializedOperation(groups.queues, groupId, () =>
      retryBotGroupWrite(groups, async () => {
        if (!isCurrent()) {
          return []
        }
        const root = groups.store.message(rootRequestId)
        const run = root?.orchestration
        if (!root || !run || !isOrchestrationRunActive(run)) {
          return []
        }
        if (run.status === 'planning' && run.planOperationId === turn.operationId) {
          return settlePlanningTurn({
            groups,
            root,
            run,
            turn,
            outcome,
            reply,
            isCurrent,
            errorText,
            reasonCode
          })
        }
        if (run.status !== 'running') {
          return []
        }
        return settleStageTaskTurn({
          groups,
          root,
          run,
          turn,
          outcome,
          isCurrent,
          errorText,
          reasonCode
        })
      })
    )) ?? []

  for (const line of linesToDeliver) {
    for (const nextTurn of line.turns) {
      void deliverTurn(groups, line, nextTurn)
    }
  }
}

/** Notifies orchestration when a turn fails during delivery, withdrawal, retirement, or switch refusal. */
export async function settleOrchestratedTurnFailure(
  groups: BotGroupRuntime,
  messageId: string,
  turn: Pick<BotGroupTurn, 'operationId' | 'botId' | 'botName'>,
  error: unknown,
  isCurrent: () => boolean = groups.ownsDatabase,
  reasonCode?: BotGroupOrchestrationReasonCode,
  outcome: 'error' | 'stopped' = 'error'
): Promise<void> {
  try {
    const found = await retryBotGroupWrite(groups, () => {
      const source = groups.store.message(messageId)
      if (!source) {
        return null
      }
      const root = groups.store.message(rootOf(source).rootRequestId)
      return isOrchestratedGroupTurn(root, source, turn) ? { source, root } : null
    })
    if (!found || !isCurrent()) {
      return
    }
    const text = reasonCode ? undefined : errorMessage(error)
    await advanceGroupOrchestration(groups, messageId, turn, outcome, null, isCurrent, {
      errorText: text,
      reasonCode
    })
  } catch (settlementError) {
    console.warn('[bot-groups] failed to settle orchestrated turn', settlementError)
  }
}
