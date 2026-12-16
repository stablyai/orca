// Item rules: a bot's ask on one of its items starts the automations whose item rule takes it. Only
// bots' writes count; the owner's own changes start nothing.
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { isItemTrigger, type AutomationItemTrigger } from '../../shared/automation-item-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import { formatBotDeepLink } from '../../shared/bot-deep-link'
import type { Bot } from '../../shared/bot-types'
import { formatBotItemNumber, type BotItem } from '../../shared/bots/bot-items'
import type { BotItemEventRecord } from './bot-items-schema'

export type BotItemAutomationStart = { automationId: string; event: AutomationRunEvent }

/** The ask a write made: its move to Needs you, or a new ask while it already is. */
function isAsk(record: BotItemEventRecord): boolean {
  return record.kind === 'status' && record.data.to === 'needs_you'
}

function takesBot(rule: AutomationItemTrigger, bot: Pick<Bot, 'id' | 'name'> | undefined): boolean {
  if (!rule.bots?.length) {
    return true
  }
  return rule.bots.some(
    (entry) => entry === bot?.id || entry.toLowerCase() === bot?.name.toLowerCase()
  )
}

/**
 * The runs one bot write starts: each enabled bot automation's item rule that takes its ask.
 * A write made from one of the automation's own runs never starts it again, so an ask can't loop.
 */
export function botItemAutomationStarts(input: {
  automations: readonly Pick<Automation, 'id' | 'enabled' | 'bot' | 'on'>[]
  bots: readonly Pick<Bot, 'id' | 'name'>[]
  item: Pick<BotItem, 'uid' | 'number' | 'title' | 'owner' | 'question'>
  write: readonly BotItemEventRecord[]
  /** The chats the write came from: the writer's session and its root. */
  writerChats: readonly string[]
  /** The chats an automation's runs went to. */
  runChats: (automationId: string) => readonly string[]
  /** A chat's lineage root: a run's chat may since have moved on by /clear. */
  chatRoot: (chatId: string) => string
}): BotItemAutomationStart[] {
  const { item } = input
  const owner = input.bots.find((bot) => bot.id === item.owner.botId)
  const botName = owner?.name ?? item.owner.name ?? 'a bot'
  const fromBot = input.write.filter((record) => record.actor.kind === 'bot')
  const starts: BotItemAutomationStart[] = []
  for (const automation of input.automations) {
    const rules = (automation.on ?? []).filter(isItemTrigger)
    if (!automation.enabled || !automation.bot || rules.length === 0) {
      continue
    }
    const runChats = new Set(input.runChats(automation.id).map(input.chatRoot))
    if (input.writerChats.some((chat) => runChats.has(input.chatRoot(chat)))) {
      continue
    }
    const keys = new Set<string>()
    for (const rule of rules.filter((entry) => takesBot(entry, owner))) {
      for (const record of fromBot) {
        const key = `item:${item.uid}:${record.id}`
        if (!isAsk(record) || keys.has(key)) {
          continue
        }
        keys.add(key)
        starts.push({
          automationId: automation.id,
          event: {
            triggerId: rule.id,
            source: 'item',
            event: rule.event,
            key,
            subject: `item:${item.uid}`,
            occurredAt: record.createdAt,
            actor: botName,
            place: `${formatBotItemNumber(item.number)} ${item.title}`,
            url: formatBotDeepLink({ botId: item.owner.botId, botItem: item.number }),
            ...(item.question?.text ? { text: item.question.text } : {}),
            item: { number: item.number, bot: botName }
          }
        })
        break
      }
    }
  }
  return starts
}
