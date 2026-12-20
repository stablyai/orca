import {
  EVENT_ONLY_SCHEDULE,
  isConnectorTrigger,
  type AutomationEventTrigger
} from '../../shared/automation-event-triggers'
import {
  isNewBotAutomationConversation,
  type AutomationBotResultsTo,
  type AutomationBotRunsIn,
  type AutomationBotTarget
} from '../../shared/automations/automation-definition'
import { BOT_CHAT_ID_PREFIX } from '../../shared/bots/bot-chat-row'
import { legacyPlaceOf } from '../../shared/connector-place-names'
import { getOptionalPositiveIntegerFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

export type RunsInChoice = Pick<AutomationBotTarget, 'runsIn' | 'chat'>

/** new, hidden, chat (the Home Chat), or chat:<id> for one of the bot's chats as `orca bot chats` prints it. */
export function parseRunsIn(raw: string | undefined, fallback: AutomationBotRunsIn): RunsInChoice {
  if (raw === undefined || raw === 'new' || raw === 'chat' || raw === 'hidden') {
    return { runsIn: raw ?? fallback }
  }
  const id = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length).trim() : ''
  if (id) {
    return { runsIn: 'chat', chat: { sessionId: id } }
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--runs-in must be new, hidden, chat or chat:<id>'
  )
}

export type DeliverOnlyFlagPatch = Partial<NonNullable<AutomationBotTarget['deliverOnly']>>

const BOT_ONLY_DELIVERY_FLAGS = [
  'deliver-only',
  'no-deliver-only',
  'deliver-max-length',
  'deliver-max-per-hour',
  'deliver-fallback-to-agent',
  'no-deliver-fallback-to-agent',
  'delete-chat-after-run',
  'no-delete-chat-after-run'
] as const

export function hasBotOnlyDeliveryFlags(flags: Map<string, string | boolean>): boolean {
  return BOT_ONLY_DELIVERY_FLAGS.some((flag) => flags.has(flag))
}

function getStrictOptionalPositiveIntegerFlag(
  flags: Map<string, string | boolean>,
  name: string
): number | undefined {
  if (!flags.has(name)) {
    return undefined
  }
  const raw = flags.get(name)
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new RuntimeClientError('invalid_argument', `--${name} must be a positive integer`)
  }
  return getOptionalPositiveIntegerFlag(flags, name)
}

export function getDeliverOnlyFlagPatch(
  flags: Map<string, string | boolean>
): DeliverOnlyFlagPatch | undefined {
  const enable = flags.has('deliver-only')
  const disable = flags.has('no-deliver-only')
  if (enable && disable) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --deliver-only or --no-deliver-only, not both.'
    )
  }
  const maxLength = getStrictOptionalPositiveIntegerFlag(flags, 'deliver-max-length')
  const maxPerHour = getStrictOptionalPositiveIntegerFlag(flags, 'deliver-max-per-hour')
  const fallback = flags.has('deliver-fallback-to-agent')
  const noFallback = flags.has('no-deliver-fallback-to-agent')
  if (fallback && noFallback) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --deliver-fallback-to-agent or --no-deliver-fallback-to-agent, not both.'
    )
  }
  if (
    !enable &&
    !disable &&
    maxLength === undefined &&
    maxPerHour === undefined &&
    !fallback &&
    !noFallback
  ) {
    return undefined
  }
  return {
    ...(disable ? { enabled: false } : enable ? { enabled: true } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
    ...(maxPerHour !== undefined ? { maxPerHour } : {}),
    ...(fallback ? { fallbackToAgent: true } : noFallback ? { fallbackToAgent: false } : {})
  }
}

export function getDeliverOnlyFlags(
  flags: Map<string, string | boolean>,
  existing?: AutomationBotTarget['deliverOnly']
): AutomationBotTarget['deliverOnly'] | undefined {
  const patch = getDeliverOnlyFlagPatch(flags)
  if (!patch) {
    return undefined
  }
  return {
    ...existing,
    ...patch,
    enabled: patch.enabled ?? existing?.enabled ?? false
  }
}

export function getDeleteChatAfterRunFlag(
  flags: Map<string, string | boolean>
): boolean | undefined {
  const enable = flags.has('delete-chat-after-run')
  const disable = flags.has('no-delete-chat-after-run')
  if (enable && disable) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use either --delete-chat-after-run or --no-delete-chat-after-run, not both.'
    )
  }
  return enable ? true : disable ? false : undefined
}

export function parseResultsTo(raw: string | undefined): AutomationBotResultsTo | undefined {
  if (
    raw === undefined ||
    raw === 'chat' ||
    raw === 'none' ||
    raw === 'thread' ||
    raw === 'owner'
  ) {
    return raw
  }
  const [kind, ...rest] = raw.split(':')
  const place = rest.join(':').trim()
  if (place && kind === 'channel') {
    return { channel: legacyPlaceOf('slack', place) ?? place }
  }
  if (place && kind === 'linear') {
    return { linearIssue: place }
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--results-to must be chat, thread, owner, none, channel:<channel> or linear:<issue>'
  )
}

export function defaultResultsTo(
  runsIn: AutomationBotRunsIn,
  on: readonly AutomationEventTrigger[] | undefined,
  schedule: { dtstart: number },
  threadReplies: boolean
): AutomationBotResultsTo {
  const eventsOnly = schedule.dtstart === EVENT_ONLY_SCHEDULE.dtstart && Boolean(on?.length)
  return threadReplies &&
    eventsOnly &&
    isNewBotAutomationConversation(runsIn) &&
    (on ?? []).every(isConnectorTrigger)
    ? 'thread'
    : 'chat'
}
