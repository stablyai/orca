// `--on "orca.item_closed item=… bot=… status=…"`,
// `--on "orca.item_status_changed item=… bot=… status=…"`, and
// `--on "orca.worker_settled dispatch=… item=… outcome=…"`: rules this host checks locally.
import { createHash } from 'node:crypto'
import {
  isOrcaItemClosedStatus,
  isValidOrcaDispatchId,
  ORCA_WORKER_OUTCOMES,
  orcaItemStatusCliName,
  parseOrcaItemStatus,
  parseOrcaWorkerOutcome,
  type AutomationOrcaTrigger,
  type OrcaEventKind
} from '../../shared/automation-orca-triggers'
import { BOT_ITEM_STATUSES } from '../../shared/bots/bot-items'
import { RuntimeClientError } from '../runtime/connection/types'

type Entry = readonly [key: string, value: string, ...written: string[]]

export type OrcaTriggerHead = `orca.${OrcaEventKind}`

const ITEM_KEYS = ['item', 'bot', 'status'] as const
const WORKER_KEYS = ['dispatch', 'item', 'outcome'] as const
const MAX_BOT_LENGTH = 200

const VALID_ITEM_STATUS_WORDS = BOT_ITEM_STATUSES.map(orcaItemStatusCliName).join(', ')

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

function valuesOf<Key extends string>(
  spec: string,
  entries: readonly Entry[],
  keys: readonly Key[]
): Map<Key, string> {
  const values = new Map<Key, string>()
  for (const [key, value] of entries) {
    const known = keys.find((entry) => entry === key)
    if (!known) {
      throw invalid(
        `Unknown filter "${key}=" in --on "${spec}". Use ${keys.map((entry) => `${entry}=`).join(', ')}.`
      )
    }
    if (values.has(known) || !value.trim()) {
      throw invalid(`--on "${spec}" needs one value for ${known}=.`)
    }
    values.set(known, value.trim())
  }
  return values
}

function parseItemNumber(spec: string, raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!/^[1-9]\d*$/.test(raw)) {
    throw invalid(`--on "${spec}": item= takes a positive item number (e.g. item=42).`)
  }
  const num = Number.parseInt(raw, 10)
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw invalid(`--on "${spec}": item= takes a positive item number (e.g. item=42).`)
  }
  return num
}

type OrcaRuleBody =
  | Omit<Extract<AutomationOrcaTrigger, { event: 'item_closed' }>, 'id'>
  | Omit<Extract<AutomationOrcaTrigger, { event: 'item_status_changed' }>, 'id'>
  | Omit<Extract<AutomationOrcaTrigger, { event: 'worker_settled' }>, 'id'>

function ruleId(rule: OrcaRuleBody): string {
  const canonical =
    rule.event === 'worker_settled'
      ? rule
      : {
          ...rule,
          ...(rule.bot !== undefined ? { bot: rule.bot.toLowerCase() } : {})
        }
  return `on-${createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16)}`
}

export function isOrcaTriggerHead(head: string): head is OrcaTriggerHead {
  return (
    head === 'orca.item_closed' ||
    head === 'orca.item_status_changed' ||
    head === 'orca.worker_settled'
  )
}

export function parseOrcaTrigger(
  spec: string,
  head: OrcaTriggerHead,
  entries: readonly Entry[]
): AutomationOrcaTrigger {
  if (head === 'orca.worker_settled') {
    const values = valuesOf(spec, entries, WORKER_KEYS)
    const dispatch = values.get('dispatch')
    if (dispatch !== undefined && !isValidOrcaDispatchId(dispatch)) {
      throw invalid(`--on "${spec}": dispatch= takes a dispatch id (e.g. dispatch=ctx_123).`)
    }
    const item = parseItemNumber(spec, values.get('item'))
    const rawOutcome = values.get('outcome')
    const parsedOutcome = rawOutcome === undefined ? undefined : parseOrcaWorkerOutcome(rawOutcome)
    if (rawOutcome !== undefined && parsedOutcome === null) {
      throw invalid(`--on "${spec}": outcome= must be one of ${ORCA_WORKER_OUTCOMES.join(', ')}.`)
    }
    const outcome = parsedOutcome ?? undefined
    const rule = {
      source: 'orca' as const,
      event: 'worker_settled' as const,
      ...(dispatch !== undefined ? { dispatch } : {}),
      ...(item !== undefined ? { item } : {}),
      ...(outcome !== undefined ? { outcome } : {})
    }
    return { id: ruleId(rule), ...rule }
  }

  const values = valuesOf(spec, entries, ITEM_KEYS)
  const item = parseItemNumber(spec, values.get('item'))
  const bot = values.get('bot')
  if (bot !== undefined && bot.length > MAX_BOT_LENGTH) {
    throw invalid(`--on "${spec}": bot= is too long.`)
  }
  const rawStatus = values.get('status')
  const parsedStatus = rawStatus === undefined ? undefined : parseOrcaItemStatus(rawStatus)
  if (rawStatus !== undefined && parsedStatus === null) {
    const allowed = head === 'orca.item_closed' ? 'done or canceled' : VALID_ITEM_STATUS_WORDS
    throw invalid(`--on "${spec}": status= must be ${allowed}.`)
  }
  const status = parsedStatus ?? undefined
  if (head === 'orca.item_closed') {
    if (status !== undefined && !isOrcaItemClosedStatus(status)) {
      throw invalid(
        `--on "${spec}": status= on orca.item_closed must be done or canceled (use orca.item_status_changed for open statuses).`
      )
    }
    const rule = {
      source: 'orca' as const,
      event: 'item_closed' as const,
      ...(item !== undefined ? { item } : {}),
      ...(bot !== undefined ? { bot } : {}),
      ...(status !== undefined ? { status } : {})
    }
    return { id: ruleId(rule), ...rule }
  }

  const rule = {
    source: 'orca' as const,
    event: 'item_status_changed' as const,
    ...(item !== undefined ? { item } : {}),
    ...(bot !== undefined ? { bot } : {}),
    ...(status !== undefined ? { status } : {})
  }
  return { id: ruleId(rule), ...rule }
}

function quoted(value: string): string {
  return /[\s"\\]/.test(value) ? `"${value.replace(/["\\]/g, '\\$&')}"` : value
}

/** The rule as an --on value; parsing it gives the same rule back. */
export function formatOrcaTrigger(trigger: AutomationOrcaTrigger): string {
  if (trigger.event === 'worker_settled') {
    return [
      'orca.worker_settled',
      ...(trigger.dispatch !== undefined ? [`dispatch=${trigger.dispatch}`] : []),
      ...(trigger.item !== undefined ? [`item=${trigger.item}`] : []),
      ...(trigger.outcome !== undefined ? [`outcome=${trigger.outcome}`] : [])
    ].join(' ')
  }
  return [
    `orca.${trigger.event}`,
    ...(trigger.item !== undefined ? [`item=${trigger.item}`] : []),
    ...(trigger.bot !== undefined ? [`bot=${quoted(trigger.bot)}`] : []),
    ...(trigger.status !== undefined ? [`status=${orcaItemStatusCliName(trigger.status)}`] : [])
  ].join(' ')
}

export function describeOrcaTrigger(trigger: AutomationOrcaTrigger): string {
  if (trigger.event === 'worker_settled') {
    return [
      'an orchestrated worker settles',
      ...(trigger.dispatch !== undefined ? [`dispatch ${trigger.dispatch}`] : []),
      ...(trigger.item !== undefined ? [`on item #${trigger.item}`] : []),
      ...(trigger.outcome !== undefined ? [`with outcome ${trigger.outcome}`] : [])
    ].join(', ')
  }
  if (trigger.event === 'item_closed') {
    return [
      'an Orca bot item is closed',
      ...(trigger.item !== undefined ? [`item #${trigger.item}`] : []),
      ...(trigger.bot !== undefined ? [`for bot ${trigger.bot}`] : []),
      ...(trigger.status !== undefined ? [`as ${orcaItemStatusCliName(trigger.status)}`] : [])
    ].join(', ')
  }
  return [
    "an Orca bot item's status changes",
    ...(trigger.item !== undefined ? [`item #${trigger.item}`] : []),
    ...(trigger.bot !== undefined ? [`for bot ${trigger.bot}`] : []),
    ...(trigger.status !== undefined ? [`to ${orcaItemStatusCliName(trigger.status)}`] : [])
  ].join(', ')
}

export const ORCA_TRIGGER_OPTIONS = [
  'orca:',
  '  orca.item_closed  when an Orca bot item is closed (done or canceled)',
  '  orca.item_status_changed  when an Orca bot item changes status',
  '  orca.worker_settled  when an orchestrated worker settles (succeeded, failed or stopped)',
  '  item=<number>  only this item number (positive integer); on worker_settled, only workers linked to that item',
  '  bot=<name>  item_closed and item_status_changed only: only items owned by this bot',
  '  status=<status>  item_closed: done or canceled (cancelled); item_status_changed: planned, in-progress, waiting, needs-you, done or canceled (cancelled)',
  '  dispatch=<id>  worker_settled only: only this dispatch id (e.g. ctx_...)',
  '  outcome=<outcome>  worker_settled only: succeeded, failed or stopped',
  '  Checked locally on this Orca runtime without Orca Cloud or external connectors. Combine with --once and optional --by <ISO time> to wake a chat when an item closes or a worker settles (or at the deadline if it has not yet).'
].join('\n')
