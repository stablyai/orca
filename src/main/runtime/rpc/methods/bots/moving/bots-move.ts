// Moving a bot to another computer: its owner's window starts and follows a move on the computer that
// holds the pairings, which asks each of the two computers for its part with `bots.move.peer`.
import {
  BotMoveActParams,
  BotMoveCheckParams,
  BotMoveListParams,
  BotMovePeerParams,
  BotMoveStartParams
} from '#shared/bots/moving/bot-move-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { defineMethod, type RpcContext } from '../../../core'
import { ownerOnly } from '../access/caller-gates'

const OWNER_MOVES = 'Only your owner moves a bot, in its settings in Orca.'
const callers = { phone: 'refused', teammate: 'refused' } as const

const moves = async ({ runtime }: RpcContext) =>
  (await import('../../../../../bots/moving/bot-move-drive')).runtimeBotMoves(runtime)

export const BOT_MOVE_METHODS = [
  defineMethod({
    name: 'bots.move.check',
    permission: 'workspace',
    share: 'not-shared',
    callers,
    params: BotMoveCheckParams,
    handler: async (params, context): Promise<RpcResultByMethod['bots.move.check']> => {
      ownerOnly(context, OWNER_MOVES)
      const { checkBotMove } = await import('../../../../../bots/moving/bot-move-check')
      const { problems, contents, leftovers } = await checkBotMove(context.runtime, params)
      return { problems, contents, leftovers }
    }
  }),
  defineMethod({
    name: 'bots.move.start',
    permission: 'workspace',
    share: 'not-shared',
    callers,
    params: BotMoveStartParams,
    handler: async (params, context): Promise<RpcResultByMethod['bots.move.start']> => {
      ownerOnly(context, OWNER_MOVES)
      return { move: await (await moves(context)).start(params) }
    }
  }),
  defineMethod({
    name: 'bots.move.list',
    permission: 'workspace',
    share: 'not-shared',
    callers,
    params: BotMoveListParams,
    handler: async (_params, context): Promise<RpcResultByMethod['bots.move.list']> => ({
      moves: await (await moves(context)).list()
    })
  }),
  defineMethod({
    name: 'bots.move.act',
    permission: 'workspace',
    share: 'not-shared',
    callers,
    params: BotMoveActParams,
    handler: async ({ moveId, action }, context): Promise<RpcResultByMethod['bots.move.act']> => {
      ownerOnly(context, OWNER_MOVES)
      const driver = await moves(context)
      await driver.act(moveId, action)
      return { moves: await driver.list() }
    }
  }),
  defineMethod({
    name: 'bots.move.peer',
    permission: 'workspace',
    share: 'not-shared',
    callers,
    params: BotMovePeerParams,
    handler: async (params, context): Promise<RpcResultByMethod['bots.move.peer']> => {
      ownerOnly(context, OWNER_MOVES)
      const { answerBotMovePeer } = await import('../../../../../bots/moving/bot-move-peer')
      return answerBotMovePeer(context.runtime, params)
    }
  })
]
