import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { DispatchContextRow, MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationCliCommand } from '../../workers/launch/orchestration-cli-command'
import type { ReportFollowUpAction } from '../../../../../shared/orchestration/mailbox/orchestration-report-follow-up'
import type { BotItemReportFact } from '../../../../../shared/bots/bot-item-report-hint'
import type { BotItemOwner } from '../../../../../shared/bots/bot-item-owner'
import {
  formatMessageBannerWithContent,
  formatMessagePointer
} from '../formatting/message-formatting'
import { structuredAgentSessionBlocksTooLarge } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { botItemMailImageBlocks } from './bot-item-mail-images'
import {
  structuredMailMessage,
  structuredMailSource,
  withConversationNotes
} from './structured-mail-source'

/** One member of a folded card: the message and what its own card would have carried. */
export type StructuredMailBatchMember = {
  message: MessageRow
  followUp: ReportFollowUpAction | undefined
  reportItem?: BotItemReportFact | null
  itemOwner?: BotItemOwner | null
}

/** Several orchestration messages as one chat message, so they take one turn: each whole, oldest
 *  first. Null when they are better sent one by one: images, a conversation note, or too large. */
export function structuredMailBatchMessage(input: {
  db: OrchestrationDb
  mailboxHandle: string
  dispatchId: string | null
  members: readonly StructuredMailBatchMember[]
  cliCommand: OrchestrationCliCommand
  senderSnapshot: SenderSnapshotResolver
  sessionId?: string
  conversationPlace?: (from: AgentMessageSource) => ChatMailPlace | null
}): AgentJournalMessageItem | null {
  const { members } = input
  if (members.some(({ message }) => botItemMailImageBlocks(message).length > 0)) {
    return null
  }
  const connectorOriginCache = new Map<string, DispatchContextRow['creator_turn_source']>()
  const from = structuredMailSource({
    ...input,
    batch: members.map(({ message }) => message),
    connectorOriginCache
  })
  // A bound chat's note says where its answer lands: one card only for mail it says the same of.
  const bound = input.conversationPlace?.(from) ?? null
  const sameNote = members.every(({ message }) => {
    const own = input.conversationPlace?.(
      structuredMailSource({ ...input, batch: [message], connectorOriginCache })
    )
    return own?.place === bound?.place && own?.answersThere === bound?.answersThere
  })
  if (!sameNote) {
    return null
  }
  let text = `[Orca: ${members.length} messages, oldest first; a later message from the same sender may supersede an earlier one.]`
  const contents = members.map(({ message, followUp, reportItem }) => {
    const formatted = formatMessageBannerWithContent(message, {
      cliCommand: input.cliCommand,
      followUp,
      peerMail: input.db,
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
  // The fullest note that fits; item mail never folds, so the first member's sender stands for all.
  const blocks = withConversationNotes(text, from, input, members[0]!.message.from_handle).find(
    (noted) => !structuredAgentSessionBlocksTooLarge(noted)
  )
  if (!blocks) {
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
 *  to read them with `check`, never their content again. */
export function structuredMailPointerBatchMessage(input: {
  db: OrchestrationDb
  mailboxHandle: string
  dispatchId: string | null
  members: readonly MessageRow[]
  cliCommand: OrchestrationCliCommand
  senderSnapshot: SenderSnapshotResolver
  sessionId?: string
}): AgentJournalMessageItem {
  const { members } = input
  const text = formatMessagePointer(
    members.length,
    input.mailboxHandle,
    input.cliCommand,
    undefined,
    undefined,
    members.map((message) => message.id)
  ).trim()
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }],
    from: structuredMailSource({ ...input, batch: [...members] })
  }
}

/** A card's body for its messages, and whether it carries them whole. `offered`: the message was
 *  offered whole under another send, so it is only pointed at. Null when they go one by one. */
export function structuredMailCardBody(
  input: Omit<Parameters<typeof structuredMailBatchMessage>[0], 'members'> & {
    members: readonly (StructuredMailBatchMember & { offered: boolean })[]
  }
): { body: AgentJournalMessageItem | null; whole: boolean } {
  const { members } = input
  if (members.length === 1) {
    const [only] = members
    return structuredMailMessage({ ...input, ...only!, allowWhole: !only!.offered })
  }
  if (members.every((member) => member.offered)) {
    const messages = members.map((member) => member.message)
    return {
      body: structuredMailPointerBatchMessage({ ...input, members: messages }),
      whole: false
    }
  }
  return {
    body: members.some((member) => member.offered) ? null : structuredMailBatchMessage(input),
    whole: true
  }
}
