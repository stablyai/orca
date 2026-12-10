// A bot automation's agentId is the agent its runs start on, so every reader can show and filter by
// it; a bot switching agents moves the automations that follow it.
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import { BotAgentSetupSchema, botAutomationSetup } from '../../shared/bots/bot-agent-setup'

type BotAutomationAgent = Pick<Automation, 'id' | 'agentId' | 'bot'> &
  Partial<Pick<Automation, 'on'>>
export type BotAutomationAgentPatch = Pick<Partial<Automation>, 'bot'> & { agentId: Bot['agent'] }

function runAgent(automation: BotAutomationAgent, bots: readonly Bot[]): Bot['agent'] | null {
  // A row a damaged store left empty has no bot to follow.
  const target = automation?.bot
  const bot = target && bots.find((entry) => entry.id === target.botId)
  return target && bot ? botAutomationSetup(target, bot).agent : null
}

/** A stored setup this Orca can't run (an agent since held back) is dropped, so the automation
 *  runs on its bot's agent and its next edit doesn't fail on it. */
function withoutUnreadableSetup<A extends BotAutomationAgent>(automation: A): A {
  const target = automation?.bot
  if (!target?.agentSetup || BotAgentSetupSchema.safeParse(target.agentSetup).success) {
    return automation
  }
  console.warn(
    `[bots] automation ${automation.id} named an agent setup this Orca can't run; it runs on its bot's agent now`
  )
  const { agentSetup: _dropped, ...bot } = target
  return { ...automation, bot }
}

/** As the store loads: unreadable setups go, and automations whose bots switched agents before
 *  they followed catch up. */
export function withBotAutomationAgents<A extends BotAutomationAgent>(
  automations: A[],
  bots: readonly Bot[],
  changed: () => void
): A[] {
  let moved = false
  const next = automations.map((stored) => {
    const automation = withoutUnreadableSetup(stored)
    const agent = runAgent(automation, bots)
    if (automation === stored && (agent === null || agent === automation.agentId)) {
      return stored
    }
    moved = true
    return agent === null ? automation : { ...automation, agentId: agent }
  })
  if (!moved) {
    return automations
  }
  changed()
  return next
}

/** After the bot's agent changed: its automations that follow it, and those pinned to the agent it
 *  left (enabled or not), record the new agent; a pin to any other agent stays. Each moves on its
 *  own, so one refused write leaves the rest moving; resolves to how many pins really moved. */
export async function syncBotAutomationAgents(
  automations: readonly BotAutomationAgent[],
  bot: Pick<Bot, 'id' | 'agent' | 'launch'>,
  previousAgent: Bot['agent'],
  update: (
    automationId: string,
    patch: BotAutomationAgentPatch,
    since?: Pick<Automation, 'on' | 'bot'>
  ) => Promise<unknown>
): Promise<number> {
  let moved = 0
  for (const automation of automations) {
    const target = automation.bot
    if (target?.botId !== bot.id) {
      continue
    }
    const setup = botAutomationSetup(target, bot)
    const pinMoves = setup.own && setup.agent === previousAgent && bot.agent !== previousAgent
    const patch: BotAutomationAgentPatch | null = pinMoves
      ? { agentId: bot.agent, bot: { ...target, agentSetup: { agent: bot.agent } } }
      : !setup.own && setup.agent !== automation.agentId
        ? { agentId: setup.agent }
        : null
    if (!patch) {
      continue
    }
    try {
      // A pin edited since this read is refused, not overwritten.
      await update(automation.id, patch, pinMoves ? { on: automation.on, bot: target } : undefined)
      moved += pinMoves ? 1 : 0
    } catch (error) {
      console.warn(
        `[bots] could not move automation ${automation.id} to its bot's new agent`,
        error
      )
    }
  }
  return moved
}
