import { chooseSubscription } from '../providers/accounts/subscription-fallback'
import {
  BotAgentSetupSchema,
  botOnSetup,
  botAutomationSetup,
  type BotAgentSetup
} from '../../shared/bots/bot-agent-setup'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AutomationBotLauncher } from './launch/automation-launch'
type Request = Parameters<AutomationBotLauncher>[0]
function decide(
  runtime: OrcaRuntimeService,
  automation: Request['automation'],
  primary: BotAgentSetup
) {
  const target = automation.bot
  if (!target?.fallbackSetup || target.runsIn !== 'new' || target.chat || target.home) {
    return 'primary'
  }
  const fallback = BotAgentSetupSchema.safeParse(target.fallbackSetup)
  const second =
    target.secondFallbackSetup && BotAgentSetupSchema.safeParse(target.secondFallbackSetup)
  if (!fallback.success || (second && !second.success)) {
    return 'primary'
  }
  // A bot switch can move an inherited primary onto one of the previously saved backups.
  if (!target.agentSetup) {
    if (primary.agent === fallback.data.agent) {
      return second ? chooseSubscription(runtime, primary, second.data) : 'primary'
    }
    if (primary.agent === second?.data.agent) {
      return chooseSubscription(runtime, primary, fallback.data)
    }
  }
  return chooseSubscription(runtime, primary, fallback.data, second?.data)
}
/** Leave the occurrence unclaimed so the next scheduler pass can see a replenished window.
 * Prechecks can have work of their own. Never hold those, event waits or a manual run. */
export function deferForQuota(
  runtime: OrcaRuntimeService,
  automation: Request['automation']
): boolean {
  if (!automation.bot?.fallbackSetup || automation.on?.length || automation.precheck) {
    return false
  }
  const target = automation.bot
  const bot = runtime
    .requireStore()
    .getBots?.()
    .find((entry) => entry.id === target.botId)
  return (
    !!bot && !bot.paused && decide(runtime, automation, botAutomationSetup(target, bot)) === 'defer'
  )
}

export function withRunFallback(runtime: OrcaRuntimeService, request: Request): Request {
  const { automation, target } = request
  if (!automation.bot?.fallbackSetup || target.runsIn !== 'new' || request.run.event?.threadOwner) {
    return request
  }
  const choice = decide(runtime, automation, target.bot)
  return typeof choice === 'string'
    ? request
    : { ...request, target: { ...target, bot: botOnSetup(target.bot, choice) } }
}
