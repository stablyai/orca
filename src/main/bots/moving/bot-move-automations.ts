// A moved bot's automations, as bot sharing carries them: each scheduled one is made again on the
// new computer, turned off until the bot starts there. One that runs on events (Slack, GitHub,
// Linear, Google, a webhook) needs the new computer's sign-ins and gets a new webhook URL, so it
// stays on the owner's checklist; a one-off wait stays with the old bot.
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { Bot } from '#shared/bot-types'
import { BotAgentSetupSchema, botAutomationSetup } from '#shared/bots/settings/bot-agent-setup'

const resultPlaceShape = () => ({ ref: z.string().optional(), label: z.string().optional() })

export const BotMoveAutomationSchema = lazyZodSchema(() =>
  z.object({
    name: z.string().min(1).max(500),
    prompt: z.string().max(200_000),
    rrule: z.string().min(1).max(2000),
    /** Only a zone the owner named; otherwise the new computer's own. */
    timezone: z.string().max(200).optional(),
    runsIn: z.enum(['new', 'chat']),
    /** With runsIn 'chat': the old chat's id, which the unpack maps to its moved chat. */
    chatSessionId: z.string().max(200).optional(),
    chatTitle: z.string().optional(),
    resultsTo: z.union([
      z.enum(['chat', 'none', 'thread', 'owner']),
      z.object({ channel: z.string(), ...resultPlaceShape() }),
      z.object({ linearIssue: z.string(), ...resultPlaceShape() })
    ]),
    letBotReact: z.boolean().optional(),
    precheck: z.object({ command: z.string(), timeoutSeconds: z.number() }).optional(),
    missedRunGraceMinutes: z.number().optional(),
    /** It was on, and nothing in it is tied to the old computer: the move may turn it on. */
    turnOn: z.boolean().optional(),
    agentSetup: BotAgentSetupSchema.optional(),
    /** The teammate it was made for, whom its runs act for: never the owner instead. */
    home: z.string().min(1).optional()
  })
)
export type BotMoveAutomation = z.infer<typeof BotMoveAutomationSchema>

export const BotMoveAutomationsSchema = lazyZodSchema(() =>
  z.array(BotMoveAutomationSchema).max(1000)
)

/** The bot's automations: the scheduled ones the package carries, and the names of the event ones
 *  the owner makes again. One-off waits are neither. A teammate's stays off, as when their share
 *  ends: shares don't move. */
export function botMoveAutomations(
  automations: readonly Automation[],
  botId: string,
  /** Whether the move leaves it off: it names something only the old computer has. */
  staysOff: (automation: Automation) => boolean = () => false
): { carried: BotMoveAutomation[]; eventNames: string[]; teammateNames: string[] } {
  const carried: BotMoveAutomation[] = []
  const eventNames: string[] = []
  const teammateNames: string[] = []
  for (const automation of automations) {
    const bot = automation.bot
    if (bot?.botId !== botId || automation.once) {
      continue
    }
    if (automation.on?.length) {
      eventNames.push(automation.name)
      continue
    }
    if (bot.home) {
      teammateNames.push(automation.name)
    }
    carried.push({
      name: automation.name,
      prompt: automation.prompt,
      rrule: automation.rrule,
      ...(automation.timezoneExplicit ? { timezone: automation.timezone } : {}),
      runsIn: bot.runsIn,
      ...(bot.chat ? { chatSessionId: bot.chat.sessionId } : {}),
      ...(bot.chat?.title ? { chatTitle: bot.chat.title } : {}),
      resultsTo: bot.resultsTo,
      ...(bot.letBotReact !== undefined ? { letBotReact: bot.letBotReact } : {}),
      ...(automation.precheck ? { precheck: automation.precheck } : {}),
      missedRunGraceMinutes: automation.missedRunGraceMinutes,
      turnOn: automation.enabled && !staysOff(automation) && !bot.home,
      ...(bot.agentSetup ? { agentSetup: bot.agentSetup } : {}),
      ...(bot.home ? { home: bot.home } : {})
    })
  }
  return { carried, eventNames, teammateNames }
}

/** The create for a carried automation on the new bot: turned off, and keyed by the move so a
 *  retry after a lost answer returns the one already made. Its target is only what a create never
 *  looks up: a place in an app the bot isn't connected to here yet would be refused. The saved one
 *  (`botMoveAutomationTarget`) is written after it. */
export function botMoveAutomationInput(
  automation: BotMoveAutomation,
  to: {
    bot: Pick<Bot, 'id' | 'agent' | 'launch'>
    moveId: string
    index: number
  }
) {
  return {
    creationKey: `bot-move:${to.moveId}:${to.index}`,
    name: automation.name,
    prompt: automation.prompt,
    agentId: botAutomationSetup(automation, to.bot).agent,
    bot: {
      botId: to.bot.id,
      runsIn: 'new' as const,
      resultsTo: 'chat' as const,
      ...(automation.runsIn === 'new' && automation.agentSetup
        ? { agentSetup: automation.agentSetup }
        : {})
    },
    rrule: automation.rrule,
    dtstart: Date.now(),
    ...(automation.precheck ? { precheck: automation.precheck } : {}),
    ...(automation.missedRunGraceMinutes !== undefined
      ? { missedRunGraceMinutes: automation.missedRunGraceMinutes }
      : {}),
    ...(automation.timezone ? { timezone: automation.timezone, timezoneExplicit: true } : {}),
    enabled: false
  }
}

/** The carried automation's bot target on the new bot: a chat it continued maps to that chat's
 *  moved copy; one that didn't move runs in the Home Chat. */
export function botMoveAutomationTarget(
  automation: BotMoveAutomation,
  botId: string,
  chatIds: Readonly<Record<string, string>>
): AutomationBotTarget {
  const chat = automation.chatSessionId ? chatIds[automation.chatSessionId] : undefined
  return {
    botId,
    runsIn: automation.runsIn,
    ...(chat
      ? {
          chat: {
            sessionId: chat,
            ...(automation.chatTitle ? { title: automation.chatTitle } : {})
          }
        }
      : {}),
    resultsTo: automation.resultsTo,
    ...(automation.letBotReact !== undefined ? { letBotReact: automation.letBotReact } : {}),
    ...(automation.agentSetup ? { agentSetup: automation.agentSetup } : {}),
    ...(automation.home ? { home: automation.home } : {})
  }
}
