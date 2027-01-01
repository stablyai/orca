// Starts automations on group messages the chat apps connected to this host hear, by Slack's rules: a
// person's new message, never a reply, in a group the owner is in.
import { randomUUID } from 'node:crypto'
import type { Automation } from '#shared/automations/automation-definition'
import type {
  AutomationLocalChatTrigger,
  AutomationRunEvent,
  LocalChatEventSource
} from '#shared/automation-event-triggers'
import {
  isLocalChatTrigger,
  MAX_AUTOMATION_EVENT_TEXT_LENGTH
} from '#shared/automation-event-triggers'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { Bot } from '#shared/bot-types'
import type { EventStartGate } from '../automations/automation-trigger-runs'

export type LocalMessageTriggers = {
  automations: () => readonly Pick<Automation, 'id' | 'enabled' | 'bot' | 'on'>[]
  run: (automationId: string, event: AutomationRunEvent, gate?: EventStartGate) => Promise<unknown>
}

/** A person's new group message that asked the bot nothing. */
type HeardGroupMessage = {
  source: LocalChatEventSource
  /** Every ref a rule may name its place by. */
  placeRefs: readonly string[]
  /** The topic it is in, which only a rule naming it hears. */
  topicRef?: string
  authorId: string
  /** The author as rules name people. */
  authorRef: string
  /** The same whichever of the bot's apps heard it, so each automation runs once for it. */
  key: string
  threadRef: string
  messageRef: string
  /** The conversation a run that answers in the thread takes. */
  externalId: string
  occurredAt: number
  text: string
  /** Lines on its files for the run, which no rule's words match. */
  files?: string
}

/** Asked only once a rule matches. */
type HeardMessageLookups = {
  ownerIsInGroup: () => Promise<boolean>
  /** Whether it was recalled since, where the app may send it late. */
  isGone?: () => Promise<boolean>
  names: () => Promise<{ actor?: string; place?: string }>
  /** Whether a chat already answers the message's thread. */
  threadHasChat: () => boolean
  /** Puts the thread on record, so the run's answer and the replies to it find each other. */
  openThread: () => void
}

/** The app a Lark person ref belongs to; Telegram's user ids are the same in every connection. */
const appOf = (personRef: string): string | undefined => personRef.split(':')[1]

function matchesHeardMessage(rule: AutomationLocalChatTrigger, heard: HeardGroupMessage): boolean {
  return (
    rule.source === heard.source &&
    rule.subject === heard.topicRef &&
    (!rule.in?.length || rule.in.some((place) => heard.placeRefs.includes(place))) &&
    (!rule.from?.length || rule.from.includes(heard.authorRef)) &&
    // Another Lark app's ids can't tell whether they name this author, so the rule stays silent.
    !rule.exceptFrom?.some(
      (person) => person === heard.authorRef || appOf(person) !== appOf(heard.authorRef)
    ) &&
    (!rule.textContains ||
      includesComposedSearchText(
        foldSearchText(heard.text),
        toComposedSearchQuery(foldSearchText(rule.textContains))
      ))
  )
}

export async function startHeardMessageRuns(
  { automations, run }: LocalMessageTriggers,
  bot: Pick<Bot, 'id' | 'paused'>,
  heard: HeardGroupMessage,
  lookups: HeardMessageLookups
): Promise<void> {
  if (bot.paused) {
    return
  }
  const text = sliceAtCodeUnitLimit(heard.text, MAX_AUTOMATION_EVENT_TEXT_LENGTH)
  const matched = automations().flatMap(({ id, enabled, bot: target, on }) => {
    const rule =
      enabled && target?.botId === bot.id
        ? on
            ?.filter(isLocalChatTrigger)
            .find((each) => matchesHeardMessage(each, { ...heard, text }))
        : undefined
    return rule ? [{ id, rule, inThread: target?.resultsTo === 'thread' }] : []
  })
  if (matched.length === 0 || !(await lookups.ownerIsInGroup()) || (await lookups.isGone?.())) {
    return
  }
  const { source, key, threadRef, messageRef, occurredAt, authorId, files = '' } = heard
  const room = MAX_AUTOMATION_EVENT_TEXT_LENGTH - files.length - 2
  const told = files ? `${sliceAtCodeUnitLimit(text, room)}\n\n${files}`.trim() : text
  const names = await lookups.names()
  const conversation = { source, externalId: heard.externalId }
  // One at a time: the first to answer in the thread owns it, and the next joins its chat.
  for (const { id, rule, inThread } of matched) {
    const event: AutomationRunEvent = {
      triggerId: rule.id,
      source,
      event: rule.event,
      key,
      subject: threadRef,
      messageRef,
      occurredAt,
      actorId: authorId,
      ...names,
      ...(told ? { text: told } : {}),
      ...(inThread ? { conversation } : {}),
      ...(inThread && lookups.threadHasChat()
        ? { threadOwner: { conversation, actsFor: null } }
        : {})
    }
    const gate: EventStartGate | undefined = inThread
      ? { reserve: async () => ({ event, runId: randomUUID() }), created: lookups.openThread }
      : undefined
    await run(id, event, gate).catch((error: unknown) =>
      console.warn('[local-connector] could not run an automation for a message', id, error)
    )
  }
}
