// What each of the two computers does when a bot moves between them. The order of the steps is the desktop's
// that drives them; every step is safe to repeat, and none relies on the one before having been heard.
import { randomUUID } from 'node:crypto'
import { BotMoveCancel, BotMoveOffered, BotMoveStart } from '#shared/rpc-contract/bot-move-start'
import { bindStructuredAgentSessionStream } from './structured-sessions/subscriptions/structured-agent-session-status-stream'
import type { Bot } from '#shared/bot-types'
import { ArrivingBot, BotMoveStep, type BotMoveStepReply } from '#shared/rpc-contract/bot-move-step'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group-member-session'
import { readBotChats } from '../../../native-chat/chat-deletion/orca-chat-delete'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import { forPerson, runStep, streamMove } from './chat-move'
import { cancelBotMove, startBotMove } from './bot-move-driver'
import { chatMoveMailCheck, chatWork, hasRunningWorkers } from './chat-move-check'
import { BotFolderRefused } from '../../../bots/move/bot-move-folder'
import {
  canKeepSignIns,
  chatAppsOff,
  forgetSignIns,
  keepSignIns,
  sealSignIns,
  signInKey
} from './bot-move-sign-ins'
import { handOverSignIns } from './bot-move-hand-over'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { botMoveTools } from '../../../bots/move/bot-move-tools'
import { botHomeFolder } from '../../../bots/workspaces/bot-home'
import { botMoveFault } from '../../../bots/move/bot-move-fault'
import { findCommandsOnLocalPath } from '../../../command-path/command-path-resolver'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../agent-session/launch/structured-agent-launch-support'
import { watchBotMoves } from './bot-move-runs'
import { changedInMovingBot } from './bot-move-copy'
import { stepOffered } from './bot-move-offered'
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import { MEMBER_SCOPED } from '../callers/rpc-method-callers'

const refusedWith = (error: unknown): BotMoveStepReply => {
  const code = error instanceof Error ? error.message : ''
  if (code === 'bot_move_busy') {
    return { reason: 'busy' }
  }
  if (error instanceof BotFolderRefused) {
    // What is wrong with its files is told by the next copy of them.
    return { reason: 'changed' }
  }
  if (botMoveFault(error) === 'disk') {
    // It can be why this move's own code says no.
    return { reason: 'disk' }
  }
  // Only what this move's own code says no with: anything else is a fault, and is told as one.
  if (/^bot_\w+$/.test(code)) {
    return { refused: code }
  }
  throw error
}

async function look(ctx: RpcContext, bot: Bot, signal: AbortSignal) {
  const { host, chats } = await readBotChats(ctx.runtime, bot)
  const sessions = chats.flatMap(({ records }) => records)
  const [runs, ...works] = await Promise.all([
    hasRunningWorkers(
      ctx,
      chats.map(({ root }) => root),
      signal
    ),
    ...sessions.map(({ sessionId }) => chatWork(host, sessionId, signal))
  ])
  return {
    bot: ArrivingBot.strip().parse(bot),
    // A seat in a group stays with the group, and what a /clear ended with the computer it was written on.
    sessionIds: sessions.flatMap(({ sessionId, conversationCommand }) =>
      isBotGroupMemberSession(sessionId) || conversationCommand?.replacementSessionId
        ? []
        : [sessionId]
    ),
    // What a worker reports comes to the computer it runs on.
    works: runs || works.some(({ working }) => working),
    asks: works.some(({ asks }) => asks),
    paused: bot.paused
  }
}

/** Also in its seats in groups, whose chats stay: nobody would read there what came for it. */
async function hasUnreadMail({ runtime }: RpcContext, bot: Bot) {
  const { chats } = await readBotChats(runtime, bot)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  return chats.some(({ root }) => chatMoveMailCheck(db, root)())
}

async function runBotStep(
  ctx: RpcContext,
  step: BotMoveStep,
  signal: AbortSignal
): Promise<BotMoveStepReply> {
  const { records } = ctx.runtime.parts.bots
  const { arrivals, departures } = records
  const isTarget = ['arrive', 'take', 'give-up', 'sign-in-key', 'keep'].includes(step.action)
  const asked =
    'installationId' in step
      ? step.installationId
      : isTarget
        ? step.move.targetInstallationId
        : step.move.installationId
  if (asked !== (await loadOrCreateHostInstallationId(getAppEnvironment().getPath('userData')))) {
    return { reason: 'wrong-host' }
  }
  if (step.action === 'account') {
    return { account: ctx.runtime.parts.bots.getConnectorCloud()?.signedInAccount() ?? null }
  }
  if (step.action === 'programs') {
    // As the agent itself would find them.
    const settings = ctx.runtime.parts.host.requireStore().getSettings()
    const env = await resolveHostStructuredAgentLaunchEnvironment(step.agent, settings)
    return {
      programs: [...(await findCommandsOnLocalPath(step.programs, { env }))],
      keeps: canKeepSignIns(),
      off: await chatAppsOff(ctx.runtime.parts.bots)
    }
  }
  const botId = 'botId' in step ? step.botId : step.move.botId
  const findBot = () => {
    const bot = records.list().find(({ id }) => id === botId)
    if (!bot || bot.deleting) {
      throw new Error('bot_not_found')
    }
    return bot
  }
  switch (step.action) {
    case 'tools':
      return {
        ...(await botMoveTools(botHomeFolder(findBot()), signal)),
        off: await chatAppsOff(ctx.runtime.parts.bots)
      }
    case 'look':
      return look(ctx, findBot(), signal)
    case 'lock': {
      const bot = findBot()
      await departures.lock(step.move, step.label)
      let isLocked = false
      try {
        // Nothing starts any more, so what it says now holds.
        const { works } = await look(ctx, bot, signal)
        const hasMail = !works && (await hasUnreadMail(ctx, bot))
        // A message that came meanwhile ended the lock.
        isLocked = !works && !hasMail && !signal.aborted && departures.holds(step.move)
        return isLocked ? { state: 'locked' } : { reason: hasMail ? 'mail' : 'busy' }
      } finally {
        // Nobody else would end a lock that the desktop never heard of.
        await (isLocked || departures.callOff(step.move))
      }
    }
    case 'compare': {
      const changed = await changedInMovingBot(ctx, step.move)
      // Without the earlier copy a whole new one is needed.
      return changed ? { changed } : { reason: 'changed' }
    }
    case 'open':
    case 'hear': {
      const answer = await departures[step.action](step.move)
      return answer === null
        ? { refused: 'bot_move_unreachable' }
        : typeof answer === 'string'
          ? { state: answer, left: departures.leftBehind(botId) }
          : answer
    }
    case 'call-off':
      return { state: await departures.callOff(step.move), left: departures.leftBehind(botId) }
    case 'arrive':
      return arrivals.arrive(step.move, step.bot)
    case 'take': {
      const answer = await arrivals.take(step.move)
      return typeof answer === 'string' ? { answer } : answer
    }
    case 'give-up':
      return { answer: await arrivals.cancel(step.move) }
    case 'sign-in-key': {
      const isSettled = await arrivals.settled(step.move.moveId)
      if (records.movedWith(step.move)) {
        return signInKey(step.move)
      }
      // Deleted there, or gone on to a third computer.
      const isNoMore = isSettled && !records.list().some(({ id }) => id === botId)
      return isNoMore ? { key: null } : { reason: 'busy' }
    }
    case 'hand-over': {
      const state = await departures.hear(step.move)
      const bot = records.movedWith(step.move)
      return bot
        ? sealSignIns(bot, step.key, ctx.runtime.parts.bots)
        : typeof state === 'string' && state !== 'gone'
          ? { state }
          : { reason: 'busy' }
    }
    case 'keep': {
      const bot = records.movedWith(step.move)
      return bot ? keepSignIns(step.move, step, bot, ctx.runtime.parts.bots) : { reason: 'busy' }
    }
    case 'forget': {
      const bot = records.movedWith(step.move)
      if (!bot) {
        return { reason: 'busy' }
      }
      await forgetSignIns(bot, step.kept, ctx.runtime.parts.bots)
      return { kept: [], isWhole: true }
    }
  }
}

const answer = (ctx: RpcContext, step: BotMoveStep, signal: AbortSignal) =>
  runBotStep(ctx, step, signal).catch(refusedWith)

async function stepHere(ctx: RpcContext, step: BotMoveStep, signal: AbortSignal) {
  const reply = await answer(ctx, step, signal)
  if (step.action === 'lock' && 'state' in reply) {
    // The desktop that drives the move keeps this open: without it, nobody would end the lock.
    bindStructuredAgentSessionStream(ctx, `botMove.lock:${randomUUID()}`, () => {
      void ctx.runtime.parts.bots.records.departures.callOff(step.move)
    })
  }
  return reply
}

/** At start: what a stop kept from going along. */
export const resumeBotHandOvers = (runtime: OrcaRuntimeService): void =>
  void handOverSignIns({ runtime }, answer)

export const BOT_MOVE_METHODS = [
  defineStreamingMethod({
    name: 'botMove.step',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotMoveStep,
    handler: (params, ctx, emit) => streamMove(ctx, emit, (signal) => stepHere(ctx, params, signal))
  }),
  defineStreamingMethod({
    name: 'botMove.offered',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    params: BotMoveOffered,
    handler: (params, ctx, emit) =>
      streamMove(ctx, emit, (signal) => stepOffered(ctx, params, signal, stepHere))
  }),
  defineStreamingMethod({
    name: 'botMove.start',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotMoveStart,
    handler: (params, ctx, emit) =>
      streamMove(ctx, emit, (signal) =>
        startBotMove(ctx, params, (progress) => !signal.aborted && emit(progress), {
          step: answer,
          chat: runStep
        })
      )
  }),
  defineStreamingMethod({
    name: 'botMove.watch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_params, ctx, emit) =>
      streamMove(ctx, emit, (signal) => watchBotMoves((runs) => emit(runs), signal))
  }),
  defineMethod({
    name: 'botMove.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BotMoveCancel,
    handler: ({ run }, ctx) =>
      forPerson(ctx, async () => {
        cancelBotMove(ctx, run)
        return {}
      })
  })
] as const
