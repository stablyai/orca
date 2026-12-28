import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationCliCommand } from '../../workers/launch/orchestration-cli-command'
import type { ReportFollowUpAction } from '../../../../../shared/orchestration/mailbox/orchestration-report-follow-up'
import type { BotItemReportFact } from '../../../../../shared/bots/items/bot-item-report-hint'
import type { BotItemOwner } from '../../../../../shared/bots/items/bot-item-owner'
import {
  formatMessageBannerWithContent,
  formatMessagePointer
} from '../formatting/message-formatting'
import { structuredAgentSessionBlocksTooLarge } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { botItemMailImageBlocks } from './bot-item-mail-images'
import { answerMailForChat } from '../../db/owner-messages/owner-answer-reveal'
import {
  structuredMailBatchSource,
  structuredMailMessage,
  withConversationNotes,
  type StructuredMailProvenanceCache,
  type StructuredMailSourceResult
} from './structured-mail-source'

export type StructuredMailSplitReason = 'place' | 'size'

/** One member of a folded card: the message and what its own card would have carried. */
export type StructuredMailBatchMember = {
  message: MessageRow
  followUp: ReportFollowUpAction | undefined
  reportItem?: BotItemReportFact | null
  itemOwner?: BotItemOwner | null
}

type StructuredMailBatchContext = {
  db: OrchestrationDb
  mailboxHandle: string
  dispatchId: string | null
  cliCommand: OrchestrationCliCommand
  senderSnapshot: SenderSnapshotResolver
  sessionId?: string
  itemOwner?: BotItemOwner | null
  statusRule?: string
  conversationPlace?: (from: AgentMessageSource) => ChatMailPlace | null
  provenanceCache?: StructuredMailProvenanceCache
  /** `size`: the members fit no one card; `place`: their answers land in different places. */
  onSplitSources?: (
    sources: Map<string, StructuredMailSourceResult>,
    reason: StructuredMailSplitReason
  ) => void
}

/** A bound chat's note and reply routing depend on every member agreeing on where its answer lands. */
function sameConversationPlace(
  conversationPlace: ((from: AgentMessageSource) => ChatMailPlace | null) | undefined,
  batchSource: ReturnType<typeof structuredMailBatchSource>
): boolean {
  if (!conversationPlace) {
    return true
  }
  const bound = conversationPlace(batchSource.from) ?? null
  // Null means the chat is not bound to an external conversation, so per-member routing cannot differ.
  if (!bound) {
    return true
  }
  return batchSource.everyMemberSource((ownFrom) => {
    const own = conversationPlace(ownFrom) ?? null
    return own?.place === bound.place && own?.answersThere === bound.answersThere
  })
}

function sharedItemOwner(
  members: readonly Pick<StructuredMailBatchMember, 'itemOwner'>[]
): BotItemOwner | null {
  const first = members[0]?.itemOwner ?? null
  return first && members.every((member) => member.itemOwner?.botId === first.botId) ? first : null
}

/** Several orchestration messages as one chat message, so they take one turn: each whole, oldest
 *  first. Null when they are better sent one by one: images, a conversation note, or too large. */
export function structuredMailBatchMessage(
  input: StructuredMailBatchContext & {
    members: readonly StructuredMailBatchMember[]
  }
): AgentJournalMessageItem | null {
  // Priority picks the card's mail; within it, a later message supersedes an earlier one.
  // The chat that asked reads each answer its mail only announces, as on a card of its own.
  const members = input.members
    .toSorted((a, b) => a.message.sequence - b.message.sequence)
    .map((member) => ({
      ...member,
      message: answerMailForChat(input.db, member.message, input.sessionId)
    }))
  if (members.some(({ message }) => botItemMailImageBlocks(message).length > 0)) {
    return null
  }
  const batchSource = structuredMailBatchSource({
    ...input,
    itemOwner: input.itemOwner ?? sharedItemOwner(members),
    batch: members.map(({ message }) => message)
  })
  if (!sameConversationPlace(input.conversationPlace, batchSource)) {
    input.onSplitSources?.(batchSource.memberSources(), 'place')
    return null
  }
  const { from } = batchSource
  let text = `[Orca: ${members.length} messages, oldest first; a later message from the same sender may supersede an earlier one.]`
  const contents = members.map(({ message, followUp, reportItem }) => {
    const formatted = formatMessageBannerWithContent(message, {
      cliCommand: input.cliCommand,
      followUp,
      senderRecords: input.db,
      reportItem: reportItem ?? undefined
    })
    const offset = text.length + 2
    text = `${text}\n\n${formatted.text}`
    const shift = (range: readonly [number, number] | undefined) =>
      range && ([range[0] + offset, range[1] + offset] as const)
    const { subject, body, payload } = formatted.content
    return {
      subject: shift(subject)!,
      ...(body ? { body: shift(body) } : {}),
      ...(payload ? { payload: shift(payload) } : {})
    }
  })
  // The fullest note that fits; item mail only folds with item mail, so the first member's sender stands for all.
  const blocks = withConversationNotes(text, from, input, members[0]!.message.from_handle).find(
    (noted) => !structuredAgentSessionBlocksTooLarge(noted)
  )
  if (!blocks) {
    input.onSplitSources?.(batchSource.memberSources(), 'size')
    return null
  }
  return {
    kind: 'message',
    role: 'user',
    blocks,
    from: {
      ...from,
      orchestration: {
        ...from.orchestration,
        messages: from.orchestration.messages.map((message, index) => ({
          ...message,
          content: contents[index]
        }))
      }
    }
  }
}

/** Several messages already offered whole, whose send is in doubt: one card that names them and says
 *  to read them with `check`, never their content again. Null when their conversation routing differs
 *  or the pointer card exceeds a chat message's size limit. */
export function structuredMailPointerBatchMessage(
  input: StructuredMailBatchContext & {
    members: readonly MessageRow[]
  }
): AgentJournalMessageItem | null {
  const { members } = input
  const batchSource = structuredMailBatchSource({ ...input, batch: [...members] })
  if (!sameConversationPlace(input.conversationPlace, batchSource)) {
    input.onSplitSources?.(batchSource.memberSources(), 'place')
    return null
  }
  const { from } = batchSource
  const text = formatMessagePointer(
    members.length,
    input.mailboxHandle,
    input.cliCommand,
    undefined,
    undefined,
    members.map((message) => message.id)
  ).trim()
  const blocks = [{ type: 'text' as const, text }]
  if (structuredAgentSessionBlocksTooLarge(blocks)) {
    input.onSplitSources?.(batchSource.memberSources(), 'size')
    return null
  }
  return {
    kind: 'message',
    role: 'user',
    blocks,
    from
  }
}

/** A card's body for its messages, and whether it carries them whole. `offered`: the message was
 *  offered whole under another send, so it is only pointed at. Null when they go one by one. */
export function structuredMailCardBody(
  input: Omit<Parameters<typeof structuredMailBatchMessage>[0], 'members' | 'onSplitSources'> & {
    members: readonly (StructuredMailBatchMember & { offered: boolean })[]
    precomputedFrom?: StructuredMailSourceResult
  }
): {
  body: AgentJournalMessageItem | null
  whole: boolean
  splitSources?: Map<string, StructuredMailSourceResult>
  splitReason?: StructuredMailSplitReason
} {
  const { members } = input
  if (members.length === 1) {
    const [only] = members
    return structuredMailMessage({
      ...input,
      ...only!,
      allowWhole: !only!.offered,
      precomputedFrom: only!.itemOwner ? undefined : input.precomputedFrom
    })
  }
  let split:
    | {
        splitSources: Map<string, StructuredMailSourceResult>
        splitReason: StructuredMailSplitReason
      }
    | undefined
  const withSplit = {
    ...input,
    onSplitSources: (
      splitSources: Map<string, StructuredMailSourceResult>,
      splitReason: StructuredMailSplitReason
    ) => {
      split = { splitSources, splitReason }
    }
  }
  if (members.every((member) => member.offered)) {
    const messages = members.map((member) => member.message)
    return {
      body: structuredMailPointerBatchMessage({
        ...withSplit,
        itemOwner: sharedItemOwner(members),
        members: messages
      }),
      whole: false,
      ...split
    }
  }
  return {
    body: members.some((member) => member.offered) ? null : structuredMailBatchMessage(withSplit),
    whole: true,
    ...split
  }
}
