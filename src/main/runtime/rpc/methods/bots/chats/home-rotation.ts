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
    runtime.parts.bots.records.assertEnabled()
    return {
      bot: await runtime.parts.bots.records.update(params.botId, (current) => ({
        homeRotation: patchedHomeRotationSetting(current.homeRotation?.setting, params.patch)
      }))
    }
  }
})
