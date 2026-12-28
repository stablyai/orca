import { BotHomeRotationSet } from '#shared/rpc-contract/bots-home-rotation-params'
import { patchedHomeRotationSetting } from '#shared/bots/bot-home-rotation'
import { defineMethod } from '../../../core'

export const BOT_HOME_ROTATION_METHOD = defineMethod({
  name: 'bots.homeRotation.set',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: BotHomeRotationSet,
  handler: async (params, { runtime }) => {
    runtime.bots.assertEnabled()
    return {
      bot: await runtime.bots.update(params.botId, (current) => ({
        homeRotation: patchedHomeRotationSetting(current.homeRotation?.setting, params.patch)
      }))
    }
  }
})
