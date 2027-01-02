// What the person a bot is offered to may do on its computer, to bring it to theirs: the steps of a move there,
// for that bot alone, and only while the offer is open. It is asked before every step, so an offer that is taken
// back ends a move in the middle of it. All other ways to move a bot or a chat stay closed to a teammate.
import type { BotMoveIdentity } from '#shared/bots/move/bot-move'
import type { BotMoveOffered } from '#shared/rpc-contract/bot-move-start'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { staysOf } from '../../../bots/move/bot-home-for-new-owner'
import { HOME_FOR_NEW_OWNER } from '../../../bots/move/bot-new-owner'
import { botHomeFolder } from '../../../bots/workspaces/bot-home'
import type { BotMoveStepReply } from '#shared/rpc-contract/bot-move-step'
import type { RpcContext } from '../core'
import { runStep } from './chat-move'
import { checkChatMove } from './chat-move-check'
import { transferStep } from './chat-move-transfer'

type Call = BotMoveOffered['call']
type MoveStep = Extract<Call, { method: 'botMove.step' }>['params']
type Its = {
  botId: string
  isIts: (move: BotMoveIdentity) => boolean
  isItsChat: (chat: { sessionId: string; botMove?: string }) => boolean
  isMoving: (chat: { botMove?: string; targetInstallationId: string }) => boolean
}

export function mayStepOffered(ctx: RpcContext, { offerId, call }: BotMoveOffered): boolean {
  const { callerScope, runtime } = ctx
  const { records } = runtime.parts.bots
  if (callerScope?.kind !== 'bot-share' || callerScope.viewedBy) {
    return false
  }
  if (call.method === 'chatMove.transfer' && call.params.step.action === 'release') {
    // It drops only what this caller's own steps packed, also once the offer is over.
    return true
  }
  const { botId, accountId } = callerScope
  const offer = records.ownerOffers.of(botId)
  if (offer?.offerId !== offerId || offer.to !== accountId) {
    return false
  }
  if ('installationId' in call.params && call.params.installationId !== offer.installationId) {
    return false
  }
  const isIts = (move: BotMoveIdentity) =>
    move.botId === botId &&
    move.installationId === offer.installationId &&
    move.taker?.offerId === offerId &&
    move.taker.orgId === offer.orgId &&
    move.taker.account === accountId
  const isItsChat = ({ sessionId, botMove }: { sessionId: string; botMove?: string }) =>
    botMove !== undefined && botOfSession(records, sessionId)?.id === botId
  const isMoving = ({ botMove, targetInstallationId }: Parameters<Its['isMoving']>[0]) => {
    const move = records.departures.moveOf(botId)
    return (
      move !== undefined &&
      isIts(move) &&
      move.moveId === botMove &&
      move.targetInstallationId === targetInstallationId
    )
  }
  return isStepThere(call, { botId, isIts, isItsChat, isMoving })
}

/** The cloud is asked as the move opens, for an offer can end there without this computer. */
export async function stepOffered(
  ctx: RpcContext,
  params: BotMoveOffered,
  signal: AbortSignal,
  moveStep: (ctx: RpcContext, step: MoveStep, signal: AbortSignal) => Promise<BotMoveStepReply>
) {
  const over = { reason: 'cancelled' } as const
  if (!mayStepOffered(ctx, params)) {
    return over
  }
  const { call } = params
  const { ownerOffers, departures } = ctx.runtime.parts.bots.records
  // Every try begins with a look. One that has locked the bot goes on to its end, whatever is switched off.
  if (call.method === 'botMove.step' && call.params.action === 'look') {
    const { canAnswer, isOn } = ownerOffers.standing(params.botId)
    if (!canAnswer && !departures.moveOf(params.botId)) {
      return isOn === null ? ({ reason: 'offline' } as const) : over
    }
  }
  switch (call.method) {
    case 'chatMove.step':
      return runStep(ctx, call.params, signal)
    case 'chatMove.check':
      return checkChatMove(ctx, call.params, signal)
    case 'chatMove.transfer':
      return transferStep(ctx, call.params, signal)
    case 'botMove.step': {
      const reply = await moveStep(ctx, call.params, signal)
      const { records } = ctx.runtime.parts.bots
      if ('refused' in reply && reply.refused === 'not_offered') {
        await records.ownerOffers.end(params.botId, params.offerId)
        return over
      }
      const bot = 'sessionIds' in reply && records.list().find(({ id }) => id === params.botId)
      // A home that can't be read is told by the copy of it.
      const stays = bot && (await staysOf(botHomeFolder(bot), HOME_FOR_NEW_OWNER).catch(() => null))
      return stays ? { ...reply, stays } : reply
    }
  }
}

function isStepThere({ method, params }: Call, its: Its): boolean {
  switch (method) {
    case 'botMove.step':
      return isMoveStepThere(params, its)
    case 'chatMove.check':
      return 'installationId' in params && 'sessionId' in params && its.isItsChat(params)
    case 'chatMove.step':
      return (
        (params.action === 'stop' || params.action === 'lock' || params.action === 'end') &&
        its.isItsChat(params) &&
        its.isMoving(params)
      )
    case 'chatMove.transfer': {
      const { step } = params
      switch (step.action) {
        case 'pack':
          return step.project === null && its.isItsChat(step)
        case 'pack-bot':
          return its.isIts(step.move)
        // Of the files that this caller's own steps packed.
        case 'read':
        case 'release':
          return true
        case 'hold':
        case 'prepare':
        case 'stage':
        case 'unpack-bot':
          return false
      }
    }
  }
}

function isMoveStepThere(params: MoveStep, its: Its): boolean {
  switch (params.action) {
    case 'account':
      return true
    case 'look':
      return params.botId === its.botId
    case 'lock':
    case 'compare':
    case 'open':
    case 'hear':
    case 'call-off':
      return its.isIts(params.move)
    case 'arrive':
    case 'forget':
    case 'give-up':
    case 'hand-over':
    case 'keep':
    case 'programs':
    case 'sign-in-key':
    case 'take':
    case 'tools':
      return false
  }
}
