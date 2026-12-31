import { join } from 'node:path'
import type { Bot } from '#shared/bot-types'
import { soulSpecialty } from '#shared/bot-roster'
import { readMarkdownProse } from '#shared/markdown/blank-markdown'
import {
  buildCoordinatorPlanDirective,
  buildFallbackOrchestrationStages,
  buildSequentialOrchestrationStages,
  buildSynthesisDirective,
  buildWorkerTaskDirective,
  isOrchestrationRunActive,
  parseBotGroupOrchestrationPlan,
  pickOrchestrationCoordinator,
  resolveBotGroupOrchestration,
  shouldOrchestrateBotGroupPost,
  withSynthesisStage,
  type BotGroupOrchestrationRun,
  type BotGroupOrchestrationStage,
  type BotGroupOrchestrationStep,
  type BotGroupOrchestrationTask,
  type OrchestrationBotCandidate
} from '#shared/bots/groups/bot-group-orchestration'
import type { BotGroup, BotGroupMessage, BotGroupTurn } from '#shared/bots/groups/bot-group'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { botHomeFolder, localBotHomeFilesystem } from '../workspaces/bot-home'
import type { BotGroupRuntime } from './bot-group-runtime'
import { reserveGroupTurns } from './bot-group-turn-reservation'

type InitialOrchestrationReservation = {
  turns: BotGroupTurn[]
  contexts: Map<string, string>
  history: BotGroupMessage[]
  completed: Awaited<ReturnType<typeof reserveGroupTurns>>['completed']
  orchestration: BotGroupOrchestrationRun
}

const MAX_SPECIALTY_LENGTH = 180

async function readBotSpecialty(bot: Pick<Bot, 'folder'>): Promise<string | undefined> {
  const soul = await localBotHomeFilesystem
    .readText(join(botHomeFolder(bot), 'SOUL.md'))
    .catch(() => null)
  const specialty = soulSpecialty(soul)
  if (!specialty) {
    return undefined
  }
  return specialty.length <= MAX_SPECIALTY_LENGTH
    ? specialty
    : sliceAtCodeUnitLimit(specialty, MAX_SPECIALTY_LENGTH)
}

function activeLocalBotsInOrder(
  group: BotGroup,
  bots: readonly Bot[],
  audience: readonly string[]
): Bot[] {
  const localIds = new Set(group.members.map((member) => member.botId))
  const result: Bot[] = []
  const seen = new Set<string>()
  for (const id of audience) {
    if (!localIds.has(id) || seen.has(id)) {
      continue
    }
    const bot = bots.find((candidate) => candidate.id === id && !candidate.paused)
    if (bot) {
      seen.add(id)
      result.push(bot)
    }
  }
  return result
}

/** Reserves only the initial turn(s) when a multi-bot post runs through the orchestrator. */
export async function reserveOrchestratedInitialSend(params: {
  groups: BotGroupRuntime
  group: BotGroup
  threadId: string | undefined
  bots: readonly Bot[]
  hasCommand: boolean
  audience: readonly string[]
  messageId: string
}): Promise<InitialOrchestrationReservation | null> {
  const { groups, group, threadId, bots, hasCommand, audience, messageId } = params
  if (!shouldOrchestrateBotGroupPost({ hasCommand, group, bots, audience })) {
    return null
  }
  const active = activeLocalBotsInOrder(group, bots, audience)
  if (active.length < 2) {
    return null
  }
  const participantBotIds = active.map((bot) => bot.id)
  const config = resolveBotGroupOrchestration(group.orchestration)
  if (config.mode === 'coordinator') {
    const coordinator = pickOrchestrationCoordinator(active, config.coordinatorBotId)
    if (!coordinator) {
      return null
    }
    const reserved = await reserveGroupTurns(groups, group, threadId, bots, [coordinator.id])
    const planTurn = reserved.turns[0]
    if (!planTurn) {
      return null
    }
    return {
      ...reserved,
      orchestration: {
        mode: 'coordinator',
        status: 'planning',
        coordinatorBotId: coordinator.id,
        coordinatorBotName: coordinator.name,
        participantBotIds,
        planOperationId: planTurn.operationId,
        synthesize: config.synthesize,
        onTaskFailure: config.onTaskFailure,
        activeStageIndex: -1,
        stages: []
      }
    }
  }
  const stages = buildSequentialOrchestrationStages(
    active.map((bot) => ({ id: bot.id, name: bot.name, agent: bot.agent }))
  )
  const firstTask = stages[0]?.tasks[0]
  if (!firstTask) {
    return null
  }
  const reserved = await reserveGroupTurns(groups, group, threadId, bots, [firstTask.botId])
  const firstTurn = reserved.turns[0]
  if (!firstTurn) {
    return null
  }
  stages[0] = {
    ...stages[0],
    status: 'running',
    tasks: [
      {
        ...firstTask,
        status: 'running',
        operationId: firstTurn.operationId,
        messageId
      }
    ]
  }
  return {
    ...reserved,
    orchestration: {
      mode: 'sequential',
      status: 'running',
      participantBotIds,
      synthesize: false,
      onTaskFailure: config.onTaskFailure,
      activeStageIndex: 0,
      stages
    }
  }
}

/** Whether `turn` on `message` belongs to the root post's orchestration run. */
export function isOrchestratedGroupTurn(
  root: BotGroupMessage | null | undefined,
  message: BotGroupMessage,
  turn: Pick<BotGroupTurn, 'operationId'>
): boolean {
  const run = root?.orchestration
  if (!run) {
    return false
  }
  if (run.planOperationId === turn.operationId || message.orchestrationStep !== undefined) {
    return true
  }
  return run.stages.some((stage) =>
    stage.tasks.some((task) => task.operationId === turn.operationId)
  )
}

export function findOrchestrationTaskLocation(
  run: BotGroupOrchestrationRun,
  operationId: string
): {
  stageIndex: number
  taskIndex: number
  stage: BotGroupOrchestrationStage
  task: BotGroupOrchestrationTask
} | null {
  for (const [stageIndex, stage] of run.stages.entries()) {
    const taskIndex = stage.tasks.findIndex((task) => task.operationId === operationId)
    if (taskIndex !== -1) {
      return { stageIndex, taskIndex, stage, task: stage.tasks[taskIndex] }
    }
  }
  return null
}

/** Builds the orchestration prompt framing for a planning, worker, or synthesis turn. */
export async function orchestrationTurnDirective(
  groups: BotGroupRuntime,
  message: BotGroupMessage,
  original: BotGroupMessage,
  turn: Pick<BotGroupTurn, 'operationId' | 'botId' | 'botName'>
): Promise<string | undefined> {
  const run = original.orchestration
  if (!run) {
    return undefined
  }
  if (run.planOperationId === turn.operationId) {
    const room = groups.store.room(original.groupId, original.threadId)
    const bots = groups.runtime.parts.bots.records.list()
    const allowedIds = run.participantBotIds ? new Set(run.participantBotIds) : null
    const workers: OrchestrationBotCandidate[] = []
    for (const member of room.members) {
      if (member.botId === turn.botId || (allowedIds && !allowedIds.has(member.botId))) {
        continue
      }
      const bot = bots.find((candidate) => candidate.id === member.botId && !candidate.paused)
      if (!bot) {
        continue
      }
      const specialty = await readBotSpecialty(bot)
      workers.push({
        id: bot.id,
        name: bot.name,
        agent: bot.agent,
        ...(specialty ? { specialty } : {})
      })
    }
    return buildCoordinatorPlanDirective({
      coordinatorName: turn.botName,
      workers,
      defaultSynthesize: run.synthesize
    })
  }
  const location = findOrchestrationTaskLocation(run, turn.operationId)
  const step: BotGroupOrchestrationStep | undefined =
    message.orchestrationStep ??
    (location
      ? {
          role: location.stage.kind === 'synthesize' ? 'synthesize' : 'task',
          stageIndex: location.stageIndex,
          stageCount: run.stages.length,
          stageTitle: location.stage.title,
          instruction: location.task.instruction,
          parallelCount: location.stage.tasks.length
        }
      : undefined)
  if (!step) {
    return undefined
  }
  if (step.role === 'synthesize') {
    return buildSynthesisDirective({
      coordinatorName: turn.botName,
      run
    })
  }
  const stage = location?.stage ?? run.stages[step.stageIndex]
  const parallelPeers = (stage?.tasks ?? [])
    .filter((candidate) => candidate.botId !== turn.botId)
    .map((candidate) => candidate.botName)
  return buildWorkerTaskDirective({
    step,
    coordinatorName: run.coordinatorBotName,
    parallelPeers
  })
}

function stopRunStages(
  stages: readonly BotGroupOrchestrationStage[]
): BotGroupOrchestrationStage[] {
  return stages.map((stage) =>
    stage.status === 'pending' || stage.status === 'running'
      ? {
          ...stage,
          status: 'stopped' as const,
          tasks: stage.tasks.map((task) =>
            task.status === 'pending' || task.status === 'running'
              ? { ...task, status: 'stopped' as const }
              : task
          )
        }
      : stage
  )
}

/** Cancels a single active orchestration run by its root message id (called with room queue held). */
export function cancelOrchestrationRunByMessageId(
  groups: BotGroupRuntime,
  groupId: string,
  threadId: string | undefined,
  messageId: string
): { stoppedBotIds: string[]; stoppedOperationIds: string[] } {
  const message = groups.store.message(messageId)
  const run = message?.orchestration
  if (
    !message ||
    message.groupId !== groupId ||
    message.threadId !== threadId ||
    !run ||
    !isOrchestrationRunActive(run)
  ) {
    return { stoppedBotIds: [], stoppedOperationIds: [] }
  }
  const stoppedBotIds = new Set<string>()
  const stoppedOperationIds = new Set<string>()
  if (run.status === 'planning') {
    if (run.coordinatorBotId) {
      stoppedBotIds.add(run.coordinatorBotId)
    }
    if (run.planOperationId) {
      stoppedOperationIds.add(run.planOperationId)
    }
  } else {
    const activeStage = run.stages[run.activeStageIndex]
    for (const task of activeStage?.tasks ?? []) {
      if (task.status === 'running') {
        stoppedBotIds.add(task.botId)
        if (task.operationId) {
          stoppedOperationIds.add(task.operationId)
        }
      }
    }
  }
  groups.store.update({
    ...message,
    orchestration: {
      ...run,
      status: 'stopped',
      ...(run.status === 'planning' ? { summaryCode: 'stoppedDuringPlanning' as const } : {}),
      stages: stopRunStages(run.stages)
    }
  })
  groups.changed(groupId)
  return {
    stoppedBotIds: [...stoppedBotIds],
    stoppedOperationIds: [...stoppedOperationIds]
  }
}

/** Cancels active orchestrations when the user clicks Stop in a room (called with room queue held). */
export function cancelRoomOrchestrations(
  groups: BotGroupRuntime,
  groupId: string,
  botId: string | undefined,
  threadId: string | undefined
): {
  advance: { messageId: string; turn: Pick<BotGroupTurn, 'operationId' | 'botId' | 'botName'> }[]
} {
  const advance: {
    messageId: string
    turn: Pick<BotGroupTurn, 'operationId' | 'botId' | 'botName'>
  }[] = []
  let changed = false
  for (const message of groups.store.messages(groupId, Number.MAX_SAFE_INTEGER)) {
    if (message.threadId !== threadId) {
      continue
    }
    const run = message.orchestration
    if (!run || !isOrchestrationRunActive(run)) {
      continue
    }
    if (!botId || (run.status === 'planning' && run.coordinatorBotId === botId)) {
      groups.store.update({
        ...message,
        orchestration: {
          ...run,
          status: 'stopped',
          ...(run.status === 'planning' ? { summaryCode: 'stoppedDuringPlanning' as const } : {}),
          stages: stopRunStages(run.stages)
        }
      })
      changed = true
      continue
    }
    const activeStage = run.stages[run.activeStageIndex]
    const activeTask = activeStage?.tasks.find(
      (task) => task.botId === botId && task.status === 'running' && task.operationId
    )
    if (activeTask?.operationId) {
      advance.push({
        messageId: activeTask.messageId ?? message.id,
        turn: {
          operationId: activeTask.operationId,
          botId: activeTask.botId,
          botName: activeTask.botName
        }
      })
    }
  }
  if (changed) {
    groups.changed(groupId)
  }
  return { advance }
}

/** Resolves the coordinator's planning reply into either a completed direct run or runnable stages. */
export async function resolvePlannedOrchestrationRun(params: {
  groups: BotGroupRuntime
  root: BotGroupMessage
  run: BotGroupOrchestrationRun
  coordinatorBotId: string
  replyFull: string
}): Promise<
  | { kind: 'completed'; run: BotGroupOrchestrationRun }
  | { kind: 'dispatch'; run: BotGroupOrchestrationRun }
> {
  const { groups, root, run, coordinatorBotId, replyFull } = params
  const room = groups.store.room(root.groupId, root.threadId)
  const bots = groups.runtime.parts.bots.records.list()
  const coordinator = bots.find((candidate) => candidate.id === run.coordinatorBotId)
  const allowedIds = run.participantBotIds ? new Set(run.participantBotIds) : null
  const workers: OrchestrationBotCandidate[] = room.members
    .filter(
      (member) =>
        member.botId !== run.coordinatorBotId &&
        (!allowedIds || allowedIds.has(member.botId)) &&
        (member.stoppedThroughSequence ?? 0) < root.sequence
    )
    .flatMap((member) => {
      const bot = bots.find((candidate) => candidate.id === member.botId && !candidate.paused)
      return bot ? [{ id: bot.id, name: bot.name, agent: bot.agent }] : []
    })

  if (workers.length === 0) {
    return { kind: 'completed', run: { ...run, status: 'completed', activeStageIndex: -1 } }
  }

  const parsed = parseBotGroupOrchestrationPlan(replyFull, workers, run.synthesize)
  if (parsed.kind === 'direct') {
    return {
      kind: 'completed',
      run: { ...run, status: 'completed', ...(parsed.summary ? { summary: parsed.summary } : {}) }
    }
  }

  const coordinatorCandidate = coordinator
    ? { id: coordinator.id, name: coordinator.name, agent: coordinator.agent }
    : run.coordinatorBotId && run.coordinatorBotName
      ? { id: run.coordinatorBotId, name: run.coordinatorBotName }
      : undefined

  if (parsed.kind === 'plan') {
    return {
      kind: 'dispatch',
      run: {
        ...run,
        status: 'running',
        ...(parsed.summary ? { summary: parsed.summary } : {}),
        stages: withSynthesisStage(parsed.stages, coordinatorCandidate, parsed.synthesize)
      }
    }
  }

  const { prose, linkData } = await readMarkdownProse(replyFull)
  const fallback = buildFallbackOrchestrationStages({
    replyText: replyFull,
    prose,
    linkData,
    group: room,
    coordinatorId: run.coordinatorBotId ?? coordinatorBotId,
    workers
  })
  return {
    kind: 'dispatch',
    run: {
      ...run,
      status: 'running',
      summaryCode: fallback.summaryCode,
      fallbackUsed: true,
      stages: withSynthesisStage(fallback.stages, coordinatorCandidate, run.synthesize)
    }
  }
}
