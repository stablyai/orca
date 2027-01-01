import { hostname } from 'node:os'
import { pairedLabelParts } from '#shared/orchestration/mailbox/sender-address-name'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { MessageRow } from '../../db/orchestration-records'
import { readAnswerSenderSnapshot } from '../../../../../shared/agent-session/journal/answer-sender-snapshot'
import {
  pairedLabelComputer,
  pairedSenderName,
  savedPairedSender
} from '../../../../../shared/orchestration/mailbox/paired-sender-name'
import { chatMailPayload } from './chat-mail-payload'
import { ORCHESTRATION_LEGACY_RUN_ID } from '../../../../../shared/orchestration/orchestration-rpc-contract'
import type { OrchestrationCliCommand } from '../../workers/launch/orchestration-cli-command'
import type { OrchestrationMailContent } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import { offersReplyHint } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { isTerminalHandle } from '../../../../../shared/terminal/terminal-handle-prefix'
import {
  formatReportFollowUpLine,
  type ReportFollowUpAction
} from '../../../../../shared/orchestration/mailbox/orchestration-report-follow-up'
import {
  formatBotItemReportHint,
  type BotItemReportFact
} from '../../../../../shared/bots/items/bot-item-report-hint'

// The fields of this host's own bot-request record that name a paired sender, in every shape it
// has saved them.
const RecordedBotRequest = lazyZodSchema(() =>
  z.object({
    fromBotName: z.string().nullish(),
    fromPairedComputer: z.string().optional(),
    fromPairedServer: z.string().optional(),
    fromComputer: z.string().nullish()
  })
)

function readBotRequestRecord(
  msg: MessageRow,
  senderRecords: MessageFormattingOptions['senderRecords']
) {
  const row = senderRecords?.botRequests.getBotRequest(msg.id)
  if (!row) {
    return null
  }
  try {
    const parsed = RecordedBotRequest.safeParse(JSON.parse(row.record))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function pairedSenderOf(
  msg: MessageRow,
  senderRecords: MessageFormattingOptions['senderRecords'],
  record: ReturnType<typeof readBotRequestRecord>
): string | null {
  const paired = record ? savedPairedSender(record) : null
  if (paired) {
    return pairedSenderName(paired, msg.from_handle)
  }
  const computer = pairedLabelComputer(msg.from_handle)
  if (
    !computer ||
    senderRecords?.peerMail.getPeerMailMessage(msg.id)?.sender_label !== msg.from_handle
  ) {
    return null
  }
  const saved = readAnswerSenderSnapshot(msg.answer_sender_snapshot)
  const sender = saved?.party.address === msg.from_handle ? saved : undefined
  return pairedSenderName(
    { computer: sender?.host ?? computer, botName: sender?.bot ? sender.name : null },
    msg.from_handle
  )
}

const BANNER_WIDTH = 60
const SEPARATOR = '─'.repeat(BANNER_WIDTH)

type MessageFormattingAuthority =
  | 'current'
  | 'legacy_compatibility'
  | 'legacy_recovery_replay'
  | 'legacy_read_only'

type MessageFormattingOptions = {
  authority?: MessageFormattingAuthority
  /** Recorded links distinguish peer mail from local messages with similar sender labels; a bot
   *  request's own record names a paired sender. */
  senderRecords?: {
    peerMail: { getPeerMailMessage(id: string): { sender_label: string } | undefined }
    botRequests: { getBotRequest(id: string): { record: string } | undefined }
  }
  supportedActionHints?: readonly string[]
  /** The CLI name the recipient runs; a chat's reply line must name the one it has. */
  cliCommand?: OrchestrationCliCommand
  /** A finished task's report offers its follow-up instead of a reply its worker would never read. */
  followUp?: ReportFollowUpAction
  /** The open item a finished worker was started for, read when the report is shown. */
  reportItem?: BotItemReportFact
  /** Mail put into a chat: leaves out what Orca writes into the payload for itself. */
  inChat?: true
}

function resolveAuthority(
  msg: MessageRow,
  authority: MessageFormattingAuthority | undefined
): MessageFormattingAuthority {
  if (authority) {
    return authority
  }
  return msg.run_id === ORCHESTRATION_LEGACY_RUN_ID ||
    msg.delivery_contract === 'legacy_direct' ||
    msg.delivery_contract === 'audit_only'
    ? 'legacy_read_only'
    : 'current'
}

function appendLegacyGuidance(
  lines: string[],
  authority: MessageFormattingAuthority,
  supportedActionHints: readonly string[]
): void {
  if (authority === 'legacy_read_only') {
    lines.push('[Inspection only: reply and acknowledgment are unavailable.]')
    return
  }
  if (authority === 'legacy_compatibility') {
    lines.push('[Use only the supported legacy action shown below.]')
  } else if (authority === 'legacy_recovery_replay') {
    lines.push(
      '[This bounded recovery replay may already have been seen. Use only the action shown below.]'
    )
  }
  for (const hint of supportedActionHints) {
    lines.push(`[Supported action: ${hint}]`)
  }
}

export function formatMessageBanner(msg: MessageRow, options: MessageFormattingOptions): string
export function formatMessageBanner(msg: MessageRow): string
export function formatMessageBanner(
  msg: MessageRow,
  options: MessageFormattingOptions = {}
): string {
  return formatMessageBannerWithContent(msg, options).text
}

export function formatMessageBannerWithContent(
  msg: MessageRow,
  options: MessageFormattingOptions = {}
): { text: string; content: OrchestrationMailContent } {
  const priorityTag =
    msg.priority === 'urgent' ? ' [URGENT]' : msg.priority === 'high' ? ' [HIGH]' : ''
  const authority = resolveAuthority(msg, options.authority)
  const authorityTag =
    authority === 'legacy_compatibility'
      ? ' [LEGACY COMPATIBILITY]'
      : authority === 'legacy_recovery_replay'
        ? ' [LEGACY RECOVERY REPLAY — MAY HAVE BEEN SEEN]'
        : authority === 'legacy_read_only'
          ? ' [LEGACY READ-ONLY]'
          : ''
  const botRequest = readBotRequestRecord(msg, options.senderRecords)
  const paired = pairedSenderOf(msg, options.senderRecords, botRequest)
  const from =
    paired ??
    (isTerminalHandle(msg.from_handle)
      ? msg.from_handle
      : `${msg.from_handle.toUpperCase()} (${msg.from_handle})`)

  const header = `──── From: ${from}${priorityTag}${authorityTag} (${msg.type}) ────`

  const lines: string[] = [header]
  const appendField = (value: string, prefix = '', suffix = ''): readonly [number, number] => {
    const start = lines.reduce((length, line) => length + line.length + 1, prefix.length)
    lines.push(prefix + value + suffix)
    return [start, start + value.length]
  }
  const subject = appendField(msg.subject, 'Subject: ')
  if (authority !== 'current') {
    appendLegacyGuidance(lines, authority, options.supportedActionHints ?? [])
  }

  const body = msg.body ? appendField(msg.body) : undefined
  const followUp = authority === 'current' ? options.followUp : undefined
  const shownPayload = options.inChat
    ? chatMailPayload(msg, followUp?.kind === 'send' ? followUp.dispatchId : undefined)
    : msg.payload
  const payload = shownPayload ? appendField(shownPayload, '[Payload: ', ']') : undefined

  if (followUp) {
    lines.push(`[${formatReportFollowUpLine(followUp, options.cliCommand ?? 'orca')}]`)
  } else if (authority === 'current' && offersReplyHint(msg.from_handle, msg.type)) {
    const explicitFrom =
      msg.to_handle.startsWith('run:') || msg.to_handle.startsWith('dispatch:')
        ? ''
        : ` --from ${msg.to_handle}`
    lines.push(
      `[Reply: ${options.cliCommand ?? 'orca'} orchestration reply --id ${msg.id}${explicitFrom} --body '...']`
    )
  }
  if (authority === 'current' && options.reportItem) {
    lines.push(`[${formatBotItemReportHint(options.reportItem, options.cliCommand ?? 'orca')}]`)
  }
  lines.push(SEPARATOR)

  return {
    text: lines.join('\n'),
    content: { subject, ...(body ? { body } : {}), ...(payload ? { payload } : {}) }
  }
}

/** A `check` must name its mailbox: a plain check reads only the terminal's newest Run. */
export function orchestrationCheckMailboxFlag(mailboxHandle: string | undefined): string {
  if (mailboxHandle?.startsWith('run:')) {
    return ` --run ${mailboxHandle.slice('run:'.length)}`
  }
  if (mailboxHandle?.startsWith('dispatch:')) {
    return ` --dispatch ${mailboxHandle.slice('dispatch:'.length)}`
  }
  return ''
}

// This text is typed into a PTY. Only include bounded address labels, never message content.
function terminalSenderSummary(messages: readonly Pick<MessageRow, 'from_handle'>[]): string {
  const computer = hostname()
  const senders = new Set<string>()
  const shown = new Set<string>()
  for (const { from_handle } of messages) {
    if (senders.has(from_handle)) {
      continue
    }
    // Different addresses can share a sanitized label. Count those senders in "more".
    senders.add(from_handle)
    if (shown.size >= 4) {
      continue
    }
    const { own, suffix } = pairedLabelParts(from_handle)
    const handle = /^[\p{L}\p{M}\p{N}._:@-]{1,80}$/u.test(own) ? own : 'an agent'
    const host = (suffix ? suffix.slice(' on '.length) : computer)
      .replace(/[^\p{L}\p{M}\p{N} ._-]/gu, '_')
      .trim()
      .slice(0, 64)
    shown.add(host ? `${handle} on ${host}` : handle)
  }
  const labels = [...shown]
  if (senders.size > labels.length) {
    labels.push(`${senders.size - labels.length} more`)
  }
  return labels.length ? ` from ${labels.join(', ')}` : ''
}

export function formatMessagePointer(
  count: number,
  mailboxHandle?: string,
  cliCommand: OrchestrationCliCommand = 'orca',
  heldDeliveryId?: string,
  terminalHandle?: string,
  /** Named so a check that comes back empty is still traceable to the mail it was woken for. */
  messageIds?: readonly string[],
  terminalMessages?: readonly Pick<MessageRow, 'from_handle'>[]
): string {
  const noun = `${count === 1 ? 'message' : 'messages'}${messageIds?.length ? ` (${messageIds.join(', ')})` : ''}`
  const from = terminalMessages ? terminalSenderSummary(terminalMessages) : ''
  const mailboxFlag = orchestrationCheckMailboxFlag(mailboxHandle)
  const checkCommand = `${cliCommand} orchestration check${mailboxFlag}${terminalHandle ? ` --terminal ${terminalHandle}` : ''}`
  if (heldDeliveryId) {
    return `\nYou have ${count} new orchestration ${noun}${from} after delivery ${heldDeliveryId}, which you have not acknowledged. If you no longer have it, run \`${checkCommand}\` to see it again; once it is handled, run \`${checkCommand} --ack ${heldDeliveryId}\`, then \`${checkCommand}\` for the new mail.\n`
  }
  return `\nYou have ${count} orchestration ${noun}${from}. Run \`${checkCommand}\`.\n`
}
