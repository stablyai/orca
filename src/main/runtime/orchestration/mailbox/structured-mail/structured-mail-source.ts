import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { AGENT_STATUS_RULE } from '../../../../../shared/orchestration/mailbox/agent-status-rule'
import type { AgentMessageSource } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationCliCommand } from '../../workers/launch/orchestration-cli-command'
import type { ReportFollowUpAction } from '../../../../../shared/orchestration/mailbox/orchestration-report-follow-up'
import {
  formatMessageBannerWithContent,
  formatMessagePointer
} from '../formatting/message-formatting'
import { structuredAgentSessionBlocksTooLarge } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { botItemMailImageBlocks } from './bot-item-mail-images'
import type { BotItemReportFact } from '../../../../../shared/bots/bot-item-report-hint'
import type { BotItemOwner } from '../../../../../shared/bots/bot-item-owner'
import {
  structuredMailBatchSource,
  structuredMailSource,
  type MailSourceMessage,
  type StructuredMailProvenanceCache,
  type StructuredMailSourceInput,
  type StructuredMailSourceResult
} from './structured-mail-sender-source'

export {
  structuredMailBatchSource,
  structuredMailSource,
  type MailSourceMessage,
  type StructuredMailProvenanceCache,
  type StructuredMailSourceInput,
  type StructuredMailSourceResult
}

/** One orchestration message as one chat message: the whole message, with who it is from.
 *  `whole` is false when it would exceed a chat message's limit; that one then points at `check`
 *  and stays unread there. */
export function structuredMailMessage(input: {
  db: OrchestrationDb
  mailboxHandle: string
  dispatchId: string | null
  message: MessageRow
  /** False forces a pointer card even when the message fits, e.g. after an in-doubt whole send. */
  allowWhole?: boolean
  cliCommand: OrchestrationCliCommand
  senderSnapshot: SenderSnapshotResolver
  followUp: ReportFollowUpAction | undefined
  /** The open item a finished worker was started for: guidance after the report, kept out of its content. */
  reportItem?: BotItemReportFact | null
  /** Owning bot of Orca-authored item mail, read synchronously from persisted payload metadata. */
  itemOwner?: BotItemOwner | null
  /** The chat reading it. */
  sessionId?: string
  /** The reading chat's bound conversation and whether its answer to this mail lands there. */
  conversationPlace?: (from: AgentMessageSource) => ChatMailPlace | null
  provenanceCache?: StructuredMailProvenanceCache
  precomputedFrom?: StructuredMailSourceResult
}): { body: AgentJournalMessageItem; whole: boolean } {
  const from = input.precomputedFrom ?? structuredMailSource({ ...input, batch: [input.message] })
  if (input.allowWhole !== false) {
    const formatting = {
      cliCommand: input.cliCommand,
      followUp: input.followUp,
      peerMail: input.db
    }
    const formatted = formatMessageBannerWithContent(input.message, formatting)
    const whole = [{ type: 'text' as const, text: formatted.text }]
    // Whole or not is decided without the item line or note, as custody decides it; ones that won't fit are left off.
    if (!structuredAgentSessionBlocksTooLarge(whole)) {
      const guided = input.reportItem
        ? formatMessageBannerWithContent(input.message, {
            ...formatting,
            reportItem: input.reportItem
          }).text
        : formatted.text
      // The reply rule is dropped first, so a long mail keeps the line saying where its answer goes.
      const noted = withConversationNotes(
        guided,
        from,
        input,
        input.message.from_handle,
        input.message.payload
      ).find((blocks) => !structuredAgentSessionBlocksTooLarge(blocks))
      return {
        body: {
          kind: 'message',
          role: 'user',
          blocks: [...(noted ?? whole), ...botItemMailImageBlocks(input.message)],
          from: {
            ...from,
            orchestration: {
              ...from.orchestration,
              messages: from.orchestration.messages.map((message) => ({
                ...message,
                content: formatted.content
              }))
            }
          }
        },
        whole: true
      }
    }
  }
  const pointer = formatMessagePointer(
    1,
    input.mailboxHandle,
    input.cliCommand,
    undefined,
    undefined,
    [input.message.id]
  ).trim()
  return {
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: pointer }], from },
    whole: false
  }
}

function itemMailNumber(payload: string | null | undefined): number | null {
  if (!payload?.includes('"botItems"')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(payload)
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !('botItems' in parsed) ||
      !Array.isArray(parsed.botItems)
    ) {
      return null
    }
    const nums = new Set(
      parsed.botItems.map((e) => (e && typeof e === 'object' && 'number' in e ? e.number : null))
    )
    const [only] = nums
    return nums.size === 1 && typeof only === 'number' && Number.isInteger(only) && only > 0
      ? only
      : null
  } catch {
    return null
  }
}

function itemMailNote(
  cliCommand: OrchestrationCliCommand,
  bound: ChatMailPlace | null | undefined,
  payload: string | null | undefined
): string {
  const n = itemMailNumber(payload)
  const answer = `answer on ${n !== null ? `item ${n}` : 'the item'} with \`${cliCommand} bot item comment ${n ?? '<n>'} --text '...'\`, attaching any files with \`--file <path>\` on that comment.`
  const tail = !bound
    ? ''
    : bound.answersThere
      ? ` Your final message goes to ${bound.place} with the outcome.`
      : ` This mail did not come from ${bound.place}, so your final message stays in Orca.`
  return `[Orca: ${answer}${tail}]`
}

/** Mail says where the agent's answer lands: item mail always names the item (and its files), adding
 *  where the final message goes on a bound chat; other mail in a bound chat goes there for its own
 *  workers' reports and other agents' answers to its asks, else Orca. Peer agent mail whose answer
 *  stays in Orca also carries the agent status and mail rule; owner item mail and mail answered in a
 *  thread never do, so a person's instruction never reads as "answer only if asked".
 *  Returns the fullest note first, then one without the rule. */
export function withConversationNotes(
  text: string,
  from: ReturnType<typeof structuredMailSource>,
  {
    cliCommand,
    conversationPlace
  }: {
    cliCommand: OrchestrationCliCommand
    conversationPlace?: (from: AgentMessageSource) => ChatMailPlace | null
  },
  sender: string,
  payload?: string | null
): { type: 'text'; text: string }[][] {
  const bound = conversationPlace?.(from)
  if (sender === BOT_ITEM_MAIL_SENDER) {
    return [
      [{ type: 'text' as const, text: `${text}\n\n${itemMailNote(cliCommand, bound, payload)}` }]
    ]
  }
  const place = !bound
    ? null
    : bound.answersThere
      ? `[Orca: your final message and \`${cliCommand} bot reply\` (with any files) go to ${bound.place}.]`
      : `[Orca: this mail did not come from ${bound.place}, so your final message stays in Orca.]`
  const placed = [{ type: 'text' as const, text: place ? `${text}\n\n${place}` : text }]
  if (bound?.answersThere) {
    return [placed]
  }
  const rule = `[Agent mail. ${AGENT_STATUS_RULE}]`
  return [[{ type: 'text', text: `${text}\n\n${place ? `${rule}\n${place}` : rule}` }], placed]
}
