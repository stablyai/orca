import { BotMoveHome } from '../../../../shared/rpc-contract/bots-params'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import { ownerOnly } from './bots-caller-gates'

export const BOT_MOVE_HOME_METHOD = defineMethod({
  name: 'bots.moveHome',
  ...notShared('workspace'),
  params: BotMoveHome,
  handler: async (params, context) => {
    ownerOnly(context, 'Only the owner can move a bot home, in Orca.')
    try {
      return await context.runtime.bots.moveHome(params)
    } catch (error) {
      throw new InvalidArgumentError(
        error instanceof Error
          ? error.message
          : 'The bot home move failed. Reopen Bot settings to recover it.'
      )
    }
  }
})
