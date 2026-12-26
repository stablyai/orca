import type { JournalMailObservation } from '../../../../native-chat/agent-session-journal/submissions/journal-mail-observation'
import type { StructuredMailSendRow } from '../../db/messages/structured-mail-send-store'
import type { MessageRow } from '../../db/orchestration-records'
import {
  orchestrationMailNotice,
  readAgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { botItemMailImageBlocks } from './bot-item-mail-images'
import {
  payloadWithoutControlCharacters,
  withoutControlCharacters
} from '../formatting/message-formatting'

type Notice = NonNullable<ReturnType<typeof orchestrationMailNotice>>
type Member = Notice['messages'][number]
type Card = { mail: Notice | null; members: Map<string, Member | null> }
const cards = new WeakMap<object, Card>()

/** A card's source and its members by id, parsed once per admitted body however many of its rows
 *  ask: every row of a card is settled against the same observed body. Null when an id repeats. */
function admittedCard(body: Extract<JournalMailObservation['body'], object>): Card {
  let card = cards.get(body)
  if (!card) {
    const mail = orchestrationMailNotice(readAgentMessageSource(body.from))
    const members = new Map<string, Member | null>()
    for (const member of mail?.messages ?? []) {
      members.set(member.messageId, members.has(member.messageId) ? null : member)
    }
    card = { mail, members }
    cards.set(body, card)
  }
  return card
}

/** Compare the admitted fields, never a newly rendered address or reply line. */
export function structuredMailWasDeliveredWhole(
  attempt: StructuredMailSendRow,
  message: MessageRow,
  observation: JournalMailObservation
): boolean {
  const { body } = observation
  if (
    observation.state.kind !== 'accepted' ||
    !body ||
    body.kind !== 'message' ||
    message.id !== attempt.message_id
  ) {
    return false
  }
  const { mail, members } = admittedCard(body)
  // Item mail's stored images follow its one text block, exactly as the mail source appends them.
  const images = botItemMailImageBlocks(message)
  if (
    !mail ||
    mail.mailbox !== attempt.mailbox_handle ||
    !Array.isArray(body.blocks) ||
    body.blocks.length !== 1 + images.length ||
    images.some((image, index) => {
      const sent = body.blocks[index + 1]
      return sent?.type !== 'image-ref' || sent.path !== image.path
    })
  ) {
    return false
  }
  const block = body.blocks[0]
  if (block?.type !== 'text' || typeof block.text !== 'string') {
    return false
  }
  const member = members.get(attempt.message_id) ?? undefined
  const content = member?.content
  if (
    !member ||
    !content ||
    member.runId !== message.run_id ||
    member.from !== message.from_handle
  ) {
    return false
  }
  let end = 0
  const equal = (
    range: readonly [number, number] | undefined,
    value: string | null,
    pushedForm: (value: string) => string,
    required = false
  ) => {
    if (!required && !value) {
      return range === undefined
    }
    if (!range || !Array.isArray(range) || range.length !== 2) {
      return false
    }
    const [start, stop] = range
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(stop) ||
      start < end ||
      stop < start ||
      stop > block.text.length
    ) {
      return false
    }
    end = stop
    const sent = block.text.slice(start, stop)
    // A card admitted before control characters were written out holds the value as stored.
    return sent === value || (value !== null && sent === pushedForm(value))
  }
  return (
    equal(content.subject, message.subject, withoutControlCharacters, true) &&
    equal(content.body, message.body, withoutControlCharacters) &&
    equal(content.payload, message.payload, payloadWithoutControlCharacters)
  )
}
