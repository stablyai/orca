// `--on "item.needs_you bot=<names>"`: a rule this host checks itself when a bot writes one of its items.
import { createHash } from 'node:crypto'
import { ITEM_EVENT_KINDS, type AutomationItemTrigger } from '../../shared/automation-item-triggers'
import { RuntimeClientError } from '../runtime/connection/types'
import { EVENT_WORDS } from './automation-event-words'

type Entry = readonly [key: string, value: string, ...written: string[]]

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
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
  let named: string | undefined
  for (const [key, value] of entries) {
    if (key !== 'bot') {
      throw invalid(`Unknown filter "${key}=" in --on "${spec}". Use bot=.`)
    }
    if (named !== undefined || !value.trim()) {
      throw invalid(`--on "${spec}" needs one value for bot=.`)
    }
    named = value
  }
  const bots =
    named === undefined ? undefined : [...new Set(named.split(',').map((bot) => bot.trim()))].sort()
  // A blank name would silently widen the rule to every bot.
  if (bots?.some((bot) => !bot)) {
    throw invalid(`--on "${spec}" needs bot= to list bots, separated by commas.`)
  }
  const rule = { source: 'item' as const, event, ...(bots ? { bots } : {}) }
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
    ...(trigger.bots?.length ? [`bot=${quoted(trigger.bots.join(','))}`] : [])
  ].join(' ')
}

export function describeItemTrigger(trigger: AutomationItemTrigger): string {
  return [
    EVENT_WORDS.item[trigger.event],
    ...(trigger.bots?.length ? [`of ${trigger.bots.join(', ')}`] : [])
  ].join(', ')
}

export const ITEM_TRIGGER_OPTIONS = [
  'item:',
  ...ITEM_EVENT_KINDS.map((event) => `  item.${event}  when ${EVENT_WORDS.item[event]}`),
  '  bot=<bots>  only items of these bots, by name or id, comma-separated; any bot on this computer by default',
  "  Checked on the computer the bots run on, when a bot writes the item; your own changes start nothing, and neither does a write from this automation's own runs. The run gets the item's number and bot, and quotes the ask as information. `orca bot item show <n>` reads the whole item."
].join('\n')
