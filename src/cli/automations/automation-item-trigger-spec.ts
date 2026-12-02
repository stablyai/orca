// `--on "item.needs_you bot=<names>"`, `item.status_changed to=<statuses>` and `item.commented`: rules
// this host checks itself when a bot writes one of its items.
import { createHash } from 'node:crypto'
import { ITEM_EVENT_KINDS, type AutomationItemTrigger } from '../../shared/automation-item-triggers'
import { BOT_ITEM_STATUSES, type BotItemStatus } from '../../shared/bots/bot-items'
import { RuntimeClientError } from '../runtime/connection/types'
import { EVENT_WORDS } from './automation-event-words'

type Entry = readonly [key: string, value: string, ...written: string[]]

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

function listOf(raw: string): string[] {
  return [...new Set(raw.split(',').map((entry) => entry.trim()))].sort()
}

function isStatus(value: string): value is BotItemStatus {
  return BOT_ITEM_STATUSES.some((status) => status === value)
}

export function parseItemTrigger(
  spec: string,
  head: string,
  entries: readonly Entry[]
): AutomationItemTrigger {
  const event = ITEM_EVENT_KINDS.find((kind) => head === `item.${kind}`)
  if (!event) {
    throw invalid(
      `Unknown event "${head}". Run \`orca automations trigger-options\` for the events each source has.`
    )
  }
  const keys = event === 'status_changed' ? ['bot', 'to'] : ['bot']
  const values = new Map<string, string>()
  for (const [key, value] of entries) {
    if (!keys.includes(key)) {
      throw invalid(
        `Unknown filter "${key}=" in --on "${spec}". Use ${keys.map((entry) => `${entry}=`).join(' or ')}.`
      )
    }
    if (values.has(key) || !value.trim()) {
      throw invalid(`--on "${spec}" needs one value for ${key}=.`)
    }
    values.set(key, value)
  }
  const bots = values.has('bot') ? listOf(values.get('bot')!) : undefined
  // A blank name would silently widen the rule to every bot.
  if (bots?.some((bot) => !bot)) {
    throw invalid(`--on "${spec}" needs bot= to list bots, separated by commas.`)
  }
  const to = values.has('to') ? listOf(values.get('to')!.toLowerCase()) : undefined
  if (to && !to.every(isStatus)) {
    throw invalid(`--on "${spec}": to= takes ${BOT_ITEM_STATUSES.join(', ')}, separated by commas.`)
  }
  const rule = {
    source: 'item' as const,
    event,
    ...(bots ? { bots } : {}),
    ...(to ? { to: to.filter(isStatus) } : {})
  }
  // An unchanged rule keeps its id, so run history still names it.
  const id = `on-${createHash('sha256').update(JSON.stringify(rule)).digest('hex').slice(0, 16)}`
  return { id, ...rule }
}

function quoted(value: string): string {
  return /[\s"\\]/.test(value) ? `"${value.replace(/["\\]/g, '\\$&')}"` : value
}

/** The rule as an --on value; parsing it gives the same rule back. */
export function formatItemTrigger(trigger: AutomationItemTrigger): string {
  return [
    `item.${trigger.event}`,
    ...(trigger.bots ? [`bot=${quoted(trigger.bots.join(','))}`] : []),
    ...(trigger.to ? [`to=${trigger.to.join(',')}`] : [])
  ].join(' ')
}

export function describeItemTrigger(trigger: AutomationItemTrigger): string {
  return [
    EVENT_WORDS.item[trigger.event],
    ...(trigger.bots ? [`of ${trigger.bots.join(', ')}`] : []),
    ...(trigger.to ? [`to ${trigger.to.join(', ')}`] : [])
  ].join(', ')
}

export const ITEM_TRIGGER_OPTIONS = [
  'item:',
  ...ITEM_EVENT_KINDS.map((event) => `  item.${event}  when ${EVENT_WORDS.item[event]}`),
  '  bot=<bots>  only items of these bots, by name or id, comma-separated; any bot on this computer by default',
  `  to=<statuses>  item.status_changed only: only moves to these (${BOT_ITEM_STATUSES.join(', ')}), comma-separated`,
  "  Checked on the computer the bots run on, when a bot writes the item; your own changes start nothing, and neither does a write from this automation's own runs. The run gets the item's number and bot, and quotes the ask, comment or move as information. `orca bot item show <n>` reads the whole item."
].join('\n')
