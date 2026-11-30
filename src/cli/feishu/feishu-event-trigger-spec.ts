import { createHash } from 'node:crypto'
import {
  assertFeishuTrigger,
  FEISHU_EVENTS,
  type AutomationFeishuTrigger
} from '../../shared/automation-feishu-triggers'
import { EVENT_WORDS, SOURCE_NOTES } from '../automations/automation-event-words'
import { RuntimeClientError } from '../runtime/connection/types'

type Entry = readonly [key: string, value: string, ...written: string[]]
const KEYS = ['in', 'from', 'contains', 'subject', 'account'] as const

export function feishuEventOf(head: string): AutomationFeishuTrigger['event'] | undefined {
  return FEISHU_EVENTS.find((event) => head === `feishu.${event}`)
}

export function parseFeishuTrigger(
  event: AutomationFeishuTrigger['event'],
  entries: readonly Entry[]
): AutomationFeishuTrigger {
  const values = new Map<string, string>()
  for (const [key, value] of entries) {
    if (!KEYS.some((known) => known === key)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Unknown Feishu filter "${key}=". Use ${KEYS.map((name) => `${name}=`).join(', ')}.`
      )
    }
    if (values.has(key) || !value.trim()) {
      throw new RuntimeClientError(
        'invalid_argument',
        `feishu.${event} needs one value for ${key}=.`
      )
    }
    values.set(key, value)
  }
  const ids = (key: 'in' | 'from') => {
    const value = values.get(key)
    return value === undefined
      ? undefined
      : [...new Set(value.split(',').map((id) => id.trim()))].sort()
  }
  const rule: Omit<AutomationFeishuTrigger, 'id'> = {
    source: 'feishu',
    event,
    in: ids('in'),
    from: ids('from'),
    textContains: values.get('contains'),
    subject: values.get('subject')?.trim(),
    account: values.get('account')?.trim()
  }
  const id = `on-${createHash('sha256').update(JSON.stringify(rule)).digest('hex').slice(0, 16)}`
  const trigger = { id, ...rule }
  try {
    assertFeishuTrigger(trigger)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : String(error)
    )
  }
  return trigger
}

export function formatFeishuTrigger(trigger: AutomationFeishuTrigger): string {
  return [
    `feishu.${trigger.event}`,
    ...(trigger.in?.length ? [`in=${trigger.in.join(',')}`] : []),
    ...(trigger.from?.length ? [`from=${trigger.from.join(',')}`] : []),
    ...(trigger.textContains
      ? [`contains="${trigger.textContains.replace(/["\\]/g, '\\$&')}"`]
      : []),
    ...(trigger.subject ? [`subject=${trigger.subject}`] : []),
    ...(trigger.account ? [`account=${trigger.account}`] : [])
  ].join(' ')
}

export function describeFeishuTrigger(trigger: AutomationFeishuTrigger): string {
  return [
    EVENT_WORDS.feishu[trigger.event],
    ...(trigger.in?.length ? [`in ${trigger.in.join(', ')}`] : []),
    ...(trigger.subject ? [`in thread ${trigger.subject}`] : []),
    ...(trigger.from?.length ? [`from ${trigger.from.join(', ')}`] : []),
    ...(trigger.textContains ? [`containing "${trigger.textContains}"`] : []),
    ...(trigger.account ? [`on profile ${trigger.account}`] : [])
  ].join(', ')
}

export const FEISHU_TRIGGER_OPTIONS = [
  'feishu:',
  ...FEISHU_EVENTS.map((event) => `  feishu.${event}  when ${EVENT_WORDS.feishu[event]}`),
  '  in=<chat IDs>  up to 10 comma-separated oc_… IDs. Required for feishu.message and optional for mentions.',
  '  subject=<thread>  an omt_… thread ID or om_… root message ID for feishu.message.',
  '  from=<open IDs>  up to 10 comma-separated ou_… sender IDs.',
  '  contains="<text>"  only when the message contains this (any case).',
  '  account=<profile>  use this lark-cli profile on the Orca host.',
  `  ${SOURCE_NOTES.feishu}`,
  '  Sign in to lark-cli as a user on the Orca host, then enable Feishu with `orca feishu bot <bot> --on`.'
].join('\n')
