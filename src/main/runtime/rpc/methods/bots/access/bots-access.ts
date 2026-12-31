import { BotAccessDecide, BotAccessRedeem } from '#shared/rpc-contract/bots-params'
import {
  BOT_ACCESS_HOST_ERRORS,
  botAccessHost as accessHost,
  decideHostAccessRequest,
  listHostAccessRequests,
  redeemHostAccessRequest
} from '../../../../../bots/access/bot-access-host'
import { defineMethod } from '../../../core'
import { ownerOnly } from './caller-gates'

// Requests to be let onto a bot's Who can ask list.
export const BOT_ACCESS_METHODS = [
  // Answered as this host's Orca account; any paired client may, behind its own confirm.
  defineMethod({
    name: 'bots.access.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    // From the host's store, so every window's and phone's re-read on botsChanged costs no cloud call.
    handler: async (_params, { runtime }) =>
      runtime.parts.bots.records.enabled()
        ? (runtime.parts.bots.botAccessWatch?.list() ?? listHostAccessRequests(accessHost(runtime)))
        : { ok: true as const, value: [] }
  }),
  defineMethod({
    name: 'bots.access.decide',
    permission: 'workspace',
    share: 'not-shared',
    // The paired phone is the owner. Its answer is logged with the phone's device.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotAccessDecide,
    handler: async (params, context) => {
      ownerOnly(context, 'Only your owner answers access requests, in Orca.')
      const { runtime, pairedDeviceId } = context
      const result = await decideHostAccessRequest(
        accessHost(runtime),
        params,
        pairedDeviceId ?? null
      )
      // The answered request leaves every window's and phone's list now, not on the next tick.
      if (result.ok || result.error === BOT_ACCESS_HOST_ERRORS.notWaiting) {
        void runtime.parts.bots.botAccessWatch?.answered(params.requestId)
      }
      return result
    }
  }),
  defineMethod({
    name: 'bots.access.redeem',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotAccessRedeem,
    handler: async (params, { runtime }) => {
      runtime.parts.bots.records.assertEnabled()
      return redeemHostAccessRequest(accessHost(runtime), params)
    }
  })
]
