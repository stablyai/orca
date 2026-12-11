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

export type BotAutomationMoves = { moved: string[]; refused: string[] }

/** Before the bot is saved on its new agent: its automations pinned to the agent it leaves (enabled
 *  or not) are pinned to the new agent and launch instead; a pin to any other agent stays, so a rerun
 *  after a refusal moves only the rest. Once every pin moved, the automations that follow it record
 *  the new agent. Resolves to the names that moved and those whose write was refused. */
export async function syncBotAutomationAgents(
  automations: readonly (BotAutomationAgent & Pick<Automation, 'name'>)[],
  bot: Pick<Bot, 'id' | 'agent' | 'launch'>,
  previousAgent: Bot['agent'],
  update: (
    automationId: string,
    patch: BotAutomationAgentPatch,
    since?: Pick<Automation, 'on' | 'bot'>
  ) => Promise<unknown>
): Promise<BotAutomationMoves> {
  const result: BotAutomationMoves = { moved: [], refused: [] }
  const own = automations.filter((automation) => automation.bot?.botId === bot.id)
  const agentSetup = { agent: bot.agent, ...(bot.launch ? { launch: bot.launch } : {}) }
  for (const automation of own) {
    const target = automation.bot!
    if (target.agentSetup?.agent !== previousAgent || bot.agent === previousAgent) {
      continue
    }
    try {
      // A pin edited since this read is refused, not overwritten.
      await update(
        automation.id,
        { agentId: bot.agent, bot: { ...target, agentSetup } },
        { on: automation.on, bot: target }
      )
      result.moved.push(automation.name)
    } catch (error) {
      console.warn(
        `[bots] could not move automation ${automation.id} to its bot's new agent`,
        error
      )
      result.refused.push(automation.name)
    }
  }
  if (result.refused.length > 0) {
    return result
  }
  for (const automation of own) {
    const setup = botAutomationSetup(automation.bot!, bot)
    if (!setup.own && setup.agent !== automation.agentId) {
      // A follower's agentId only mirrors its bot; a store load repairs a failed write.
      await update(automation.id, { agentId: setup.agent }).catch((error: unknown) =>
        console.warn(`[bots] could not record automation ${automation.id}'s new agent`, error)
      )
    }
  }
  return result
}

/** Why a switch was refused: which automations moved and which still wait for a rerun. */
export function botAgentMoveRefusal(bot: Pick<Bot, 'agent'>, moves: BotAutomationMoves): string {
  const names = (list: string[]) => list.map((name) => `"${name}"`).join(', ')
  const moved = moves.moved.length > 0 ? ` Moved: ${names(moves.moved)}.` : ''
  return `Could not move ${names(moves.refused)}, so the bot stays on ${bot.agent}.${moved} Run the same switch again to move the rest.`
}
