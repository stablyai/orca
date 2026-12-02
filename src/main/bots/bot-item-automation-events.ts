// Item rules: a bot's write to one of its items starts the automations whose item rule takes it. Only
// bots' writes count; the owner's own changes start nothing.
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import { isItemTrigger, type AutomationItemTrigger } from '../../shared/automation-item-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import { formatBotDeepLink } from '../../shared/bot-deep-link'
import type { Bot } from '../../shared/bot-types'
import { formatBotItemNumber, type BotItem } from '../../shared/bots/bot-items'
import type { BotItemEventRecord } from './bot-items-schema'

export type BotItemAutomationStart = { automationId: string; event: AutomationRunEvent }

type ItemEvent = AutomationItemTrigger['event']

function itemEventsOf(
  record: BotItemEventRecord,
  item: Pick<BotItem, 'question'>
): { event: ItemEvent; to?: string; text?: string }[] {
  const text = typeof record.data.text === 'string' ? record.data.text : undefined
  if (record.kind === 'commented') {
    return [{ event: 'commented', text }]
  }
  if (record.kind !== 'status' || typeof record.data.to !== 'string') {
    return []
  }
  const to = record.data.to
  const from = typeof record.data.from === 'string' ? record.data.from : undefined
  const note = typeof record.data.note === 'string' ? record.data.note : undefined
  return [
    // Asking again while already Needs you is a new ask, not a status change.
    ...(to === 'needs_you' ? [{ event: 'needs_you' as const, text: item.question?.text }] : []),
    ...(from !== to
      ? [
          {
            event: 'status_changed' as const,
            to,
            text: [from ? `${from} → ${to}` : `→ ${to}`, note].filter(Boolean).join('\n')
          }
        ]
      : [])
  ]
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
 * The runs one bot write starts: each enabled bot automation's item rule that takes one of its events.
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
    const runChats = new Set(input.runChats(automation.id))
    if (input.writerChats.some((chat) => runChats.has(chat))) {
      continue
    }
    const keys = new Set<string>()
    for (const rule of rules.filter((entry) => takesBot(entry, owner))) {
      for (const record of fromBot) {
        const match = itemEventsOf(record, item).find(
          (entry) =>
            entry.event === rule.event &&
            (!rule.to || (entry.to !== undefined && rule.to.some((status) => status === entry.to)))
        )
        const key = `item:${item.uid}:${record.id}`
        if (!match || keys.has(key)) {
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
            ...(match.text ? { text: match.text } : {}),
            item: { number: item.number, bot: botName }
          }
        })
        break
      }
    }
  }
  return starts
}
