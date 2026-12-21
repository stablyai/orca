import {
  type AgentsMdCheckoutStatus,
  matchesAgentsMdBinding
} from '../../../../shared/bots/bot-project-agents-md'
import { BotCheckoutStatus } from '../../../../shared/rpc-contract/bots-params'
import { createCheckoutAdvisory } from '../../../bots/bot-project-agents-md'
import { currentAgentsMdBinding } from '../../../bots/bot-project-session-context'
import { defineMethod, notShared } from '../core'

const inspectCheckout = createCheckoutAdvisory()

// Metadata only, scoped to this desktop bot. Never return a directory ID or read guidance.
export const BOT_CHECKOUT_STATUS_METHOD = defineMethod({
  name: 'bots.projectAgentsMd.status',
  ...notShared('workspace'),
  params: BotCheckoutStatus,
  handler: async ({ botId, binding }, context): Promise<AgentsMdCheckoutStatus> => {
    if (
      !binding ||
      context.caller?.kind !== 'desktop' ||
      context.pairedDeviceId !== undefined ||
      context.plugin ||
      (context.callerScope && context.callerScope.kind !== 'owner')
    ) {
      return 'unavailable'
    }
    const { runtime } = context
    const store = runtime.requireStore()
    const eligible = () => {
      if (!runtime.bots.enabled() || runtime.requireStore() !== store) {
        return undefined
      }
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      return bot && matchesAgentsMdBinding(binding, currentAgentsMdBinding(bot, store))
        ? bot
        : undefined
    }
    if (!eligible()) {
      return 'unavailable'
    }
    const identity = await inspectCheckout(binding.path)
    const current = eligible()
    if (!identity || !current) {
      return 'unavailable'
    }
    const grant = current.loadProjectAgentsMd
    if (!grant) {
      return 'available'
    }
    return matchesAgentsMdBinding(grant, binding) && grant.checkoutId === identity
      ? 'approved'
      : 'stale'
  }
})
