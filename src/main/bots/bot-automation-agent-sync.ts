// A bot automation's agentId is the agent its runs start on, so every reader can show and filter by
// it; a bot switching agents moves the automations that follow it and those pinned to the old agent.
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import { BotAgentSetupSchema, botAutomationSetup } from '../../shared/bots/bot-agent-setup'

type BotAutomationAgent = Pick<Automation, 'id' | 'agentId' | 'bot'> &
  Partial<Pick<Automation, 'on'>>
export type BotAutomationAgentPatch = Pick<Partial<Automation>, 'bot'> & { agentId: Bot['agent'] }
export type BotAutomationAgentSyncResult = { moved: number; failed: number }

const AUTOMATION_CHANGED = 'automation_changed'

/** Agents whose pinned automations still need to move onto `nextAgent`. */
export function pendingBotAgentMigrations(
  previous: Pick<Bot, 'agent' | 'migratingAutomationsFrom'>,
  nextAgent: Bot['agent']
): Bot['agent'][] {
  const sources = [
    ...(previous.migratingAutomationsFrom ?? []),
    ...(previous.agent !== nextAgent ? [previous.agent] : [])
  ]
  return [...new Set(sources)].filter((agent) => agent !== nextAgent)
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

function movedAutomationPatch(
  automation: BotAutomationAgent,
  bot: Pick<Bot, 'id' | 'agent' | 'launch'>,
  previousAgents: readonly Bot['agent'][]
): { patch: BotAutomationAgentPatch; pinMoves: boolean } | null {
  const target = automation?.bot
  if (target?.botId !== bot.id) {
    return null
  }
  const setup = botAutomationSetup(target, bot)
  const pinMoves = setup.own && setup.agent !== bot.agent && previousAgents.includes(setup.agent)
  if (pinMoves) {
    // Drop the old pin so the automation follows the bot's new agent, model and effort.
    const { agentSetup: _moved, ...following } = target
    return { patch: { agentId: bot.agent, bot: following }, pinMoves: true }
  }
  if (!setup.own && setup.agent !== automation.agentId) {
    return { patch: { agentId: setup.agent }, pinMoves: false }
  }
  return null
}

/** As the store loads: unreadable setups go, and automations whose bots switched agents before
 *  every automation finished moving catch up (both followers and unfinished pin migrations). */
export function withBotAutomationAgents<A extends BotAutomationAgent>(
  automations: A[],
  bots: readonly Pick<Bot, 'id' | 'agent' | 'launch' | 'migratingAutomationsFrom'>[],
  changed: () => void
): A[] {
  let moved = false
  const next = automations.map((stored) => {
    const automation = withoutUnreadableSetup(stored)
    const target = automation?.bot
    const bot = target && bots.find((entry) => entry.id === target.botId)
    const move = bot
      ? movedAutomationPatch(automation, bot, bot.migratingAutomationsFrom ?? [])
      : null
    if (!move) {
      if (automation === stored) {
        return stored
      }
      moved = true
      return automation
    }
    moved = true
    return {
      ...automation,
      agentId: move.patch.agentId,
      ...(move.patch.bot ? { bot: move.patch.bot } : {})
    }
  })
  if (!moved) {
    return automations
  }
  changed()
  return next
}

/** After the bot's agent changed: its automations that follow it, and those pinned to an agent it
 *  left (enabled or not), move to follow the bot's new agent, model and effort; a pin to any other
 *  agent stays. On a concurrent edit, re-reads once so a repin is never overwritten while an
 *  unrelated trigger edit still moves. */
export async function syncBotAutomationAgents(
  automations: readonly BotAutomationAgent[],
  bot: Pick<Bot, 'id' | 'agent' | 'launch'>,
  previousAgents: Bot['agent'] | readonly Bot['agent'][],
  update: (
    automationId: string,
    patch: BotAutomationAgentPatch,
    since?: Pick<Automation, 'on' | 'bot'>
  ) => Promise<unknown>,
  readCurrent?: (automationId: string) => BotAutomationAgent | undefined
): Promise<BotAutomationAgentSyncResult> {
  const from = Array.isArray(previousAgents) ? previousAgents : [previousAgents]
  let moved = 0
  let failed = 0
  for (const initial of automations) {
    let automation: BotAutomationAgent = initial
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const move = movedAutomationPatch(automation, bot, from)
      if (!move) {
        break
      }
      try {
        // A pin edited since this read is refused, not overwritten.
        await update(
          automation.id,
          move.patch,
          move.pinMoves ? { on: automation.on, bot: automation.bot } : undefined
        )
        if (move.pinMoves) {
          moved += 1
        }
        break
      } catch (error) {
        if (
          attempt === 0 &&
          move.pinMoves &&
          readCurrent &&
          error instanceof Error &&
          error.message === AUTOMATION_CHANGED
        ) {
          const fresh = readCurrent(automation.id)
          if (!fresh) {
            break
          }
          automation = fresh
          continue
        }
        failed += 1
        console.warn(
          `[bots] could not move automation ${automation.id} to its bot's new agent`,
          error
        )
        break
      }
    }
  }
  return { moved, failed }
}
