import { BotIMessageSetup } from '#shared/rpc-contract/bots-connector-setup-params'
import { defineMethod } from '../../../core'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const BOT_IMESSAGE_SETUP = defineMethod({
  name: 'bots.imessage.setup',
  permission: 'accounts-admin',
  share: 'not-shared',
  // Gated on bots.chat-app-people.v1; older hosts refuse it here.
  callers: { phone: 'execution-host', teammate: 'accountWide' },
  params: BotIMessageSetup,
  handler: async (action, ctx): Promise<RpcResultByMethod['bots.imessage.setup']> => {
    const host = ctx.runtime.parts.bots.imessageHost
    if (!host) {
      return { ok: false, error: 'unavailable' }
    }
    if (action.action === 'state') {
      const card = await host.card()
      // A phone only lists it; the address and the rest stay on the computer.
      const value =
        card && ctx.clientKind === 'mobile' ? { botId: card.botId, status: card.status } : card
      return { ok: true, value }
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
