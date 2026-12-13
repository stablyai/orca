import { BotIMessageSetup } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { defineMethod } from '../core'

export const BOT_IMESSAGE_SETUP = defineMethod({
  name: 'bots.imessage.setup',
  permission: 'accounts-admin',
  share: 'not-shared',
  params: BotIMessageSetup,
  handler: async (action, ctx) => {
    const host = ctx.runtime.imessageHost
    if (!host) {
      return { ok: false, error: 'unavailable' }
    }
    if (action.action === 'state') {
      return { ok: true, value: await host.card() }
    }
    if (ctx.caller?.kind !== 'desktop' || ctx.pairedDeviceId) {
      return { ok: true, value: { step: 'local' } }
    }
    try {
      return {
        ok: true,
        value:
          action.action === 'manage'
            ? ((await host.manage(action)) ?? null)
            : await host.setup(action)
      }
    } catch (error) {
      return error instanceof Error && error.message === 'locked'
        ? { ok: true, value: { step: 'in-use' } }
        : { ok: false, error: 'unavailable' }
    }
  }
})
