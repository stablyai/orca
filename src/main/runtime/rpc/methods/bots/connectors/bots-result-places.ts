// The places a person picks for a bot automation's results, on the computer that runs the bot.
import { BotResultPlacesAsk } from '#shared/rpc-contract/bots-connector-setup-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { botResultPlaces } from '../../../../../bots/runs/bot-result-place'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { botById } from '../access/caller-bot'

export const BOT_RESULT_PLACES_METHOD = defineMethod({
  name: 'bots.resultPlaces',
  permission: 'workspace',
  share: 'not-shared',
  // Gated on automations.result-places.v1; older hosts don't have it.
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: BotResultPlacesAsk,
  handler: async (
    { botId, ...asked },
    context
  ): Promise<RpcResultByMethod['bots.resultPlaces']> => {
    // The list names private channels, and whoever asks the bot may not be in them.
    if (!isPersonRpcCaller(context)) {
      throw new InvalidArgumentError(
        "Only the bot's owner can list where its results can go. Name the channel, or pass its link or ref."
      )
    }
    const { runtime } = context
    const cloud = runtime.parts.bots.getConnectorCloud() ?? null
    return await botResultPlaces(runtime, cloud, botById(context, botId), asked)
  }
})
