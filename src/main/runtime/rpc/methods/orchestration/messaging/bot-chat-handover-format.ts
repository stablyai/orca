// Visible turn formatting, provenance, and receipt copy for one-way same-bot chat handovers.
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import {
  agentMessageSenderName,
  type AgentMessageSource
} from '#shared/agent-session/journal/agent-session-message-source'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { BotItemStatus } from '#shared/bots/items/bot-items'
import { inlineUntrusted } from '#shared/quoted-text-fence'
import { clipAtWord } from '#shared/text/surrogate-safe-text-slice'

const TITLE_MAX = 80
const MAX_SHOWN_LINKS = 12

const ITEM_STATUS_LABELS: Readonly<Record<BotItemStatus, string>> = {
  planned: 'Planned',
  working: 'In progress',
  waiting: 'Waiting',
  needs_you: 'Needs you',
  done: 'Done',
  canceled: 'Canceled'
}

export type HandoverItemSummary = {
  number: number
  title: string
  status: BotItemStatus
  links: readonly { kind: string; ref: string }[]
}

function chatLabel(chatId: string, title: string | null): string {
  const clean = title ? inlineUntrusted(clipAtWord(title, TITLE_MAX), TITLE_MAX) : ''
  return clean ? `"${clean}" (chat:${chatId})` : `chat:${chatId}`
}

export function handoverChatTitle(subject: string): string {
  return clipAtWord(subject.trim(), TITLE_MAX) || 'Handover'
}

export function handoverReassignNote(input: {
  sourceChatId: string
  sourceChatTitle: string | null
  targetChatId: string
  targetChatTitle: string | null
  subject: string
}): string {
  const from = chatLabel(input.sourceChatId, input.sourceChatTitle)
  const to = chatLabel(input.targetChatId, input.targetChatTitle)
  const subject = inlineUntrusted(clipAtWord(input.subject.trim(), 120), 120)
  return `Handed over from ${from} to ${to}: ${subject}`
}

/** Formats the visible turn injected into the receiving sibling chat, with explicit one-way
 *  provenance and do-not-reply contract. */
export function formatBotChatHandoverMessage(input: {
  sourceChatId: string
  sourceChatTitle: string | null
  subject: string
  body?: string
  priority?: 'normal' | 'high' | 'urgent'
  requestedItem?: HandoverItemSummary
}): string {
  const source = chatLabel(input.sourceChatId, input.sourceChatTitle)
  const lines: string[] = [
    `Handover from sibling chat ${source}`,
    `Subject: ${input.subject.trim()}`
  ]
  if (input.priority === 'high' || input.priority === 'urgent') {
    lines.push(`Priority: ${input.priority.toUpperCase()}`)
  }
  if (input.requestedItem) {
    const item = input.requestedItem
    const title = inlineUntrusted(item.title, 200)
    const status = ITEM_STATUS_LABELS[item.status]
    lines.push(
      `Requested item transfer: #${item.number} "${title}" (${status}) — run \`orca bot item show ${item.number}\` to confirm current ownership, full context, links, and activity.`
    )
    if (item.links.length > 0) {
      const shown = item.links
        .slice(0, MAX_SHOWN_LINKS)
        .map((link) => `${link.kind}:${inlineUntrusted(link.ref, 240)}`)
      const extra =
        item.links.length > MAX_SHOWN_LINKS ? ` (+${item.links.length - MAX_SHOWN_LINKS} more)` : ''
      lines.push(`Linked context: ${shown.join(', ')}${extra}`)
    }
  }
  const body = input.body?.trim()
  if (body) {
    lines.push('', body)
  }
  const ownershipLine = input.requestedItem
    ? `Continue this topic directly here with the person this chat is for (check \`orca bot item show ${input.requestedItem.number}\` to confirm current item ownership).`
    : 'This chat now owns this topic — continue directly here with the person this chat is for.'
  lines.push(
    '',
    `[Orca: one-way handover from your sibling chat ${source}. ${ownershipLine} Your response renders visibly in this chat's transcript. Do NOT reply back to the sending chat (there is no open mail thread or reply loop).]`
  )
  return lines.join('\n')
}

/** Agent-authored source without an orchestration mail-notice, so the message renders visibly in
 *  the target chat transcript without folding or triggering mail reply semantics. */
export function botChatHandoverSenderSource(input: {
  sourceSessionId: OrcaSessionId
  sourceChatTitle: string | null
  botName: string
  agent?: AgentType
}): AgentMessageSource {
  return {
    kind: 'agent',
    senders: [
      {
        party: {
          address: formatOrcaSessionAddress(input.sourceSessionId),
          terminalHandle: null,
          orcaSessionId: input.sourceSessionId
        },
        name: agentMessageSenderName(input.sourceChatTitle ?? input.botName),
        ...(input.agent ? { agent: input.agent } : {}),
        bot: true
      }
    ],
    orchestration: null
  }
}

export function botChatHandoverReceiptNext(input: {
  targetChatId: string
  targetSessionId: string
  targetChatTitle: string | null
  queued: boolean
  pending?: boolean
  transferredItemNumber?: number
  itemNotTransferred?: { number: number; reason: string }
  itemTransferUncertain?: { number: number; reason: string }
}): string {
  const target = chatLabel(input.targetChatId, input.targetChatTitle)
  const readCmd = `orca agent read ${input.targetSessionId}`
  if (input.queued) {
    const item = input.itemNotTransferred
      ? ` Item #${input.itemNotTransferred.number} ownership is unchanged and will not transfer automatically when accepted; confirm this handover (matching its subject) ran in \`${readCmd}\` and check \`orca bot item show ${input.itemNotTransferred.number}\` before reassigning separately, or leave item ownership unchanged until the receiving chat or an authorized operator confirms receipt.`
      : ` Inspect \`${readCmd}\` (matching this handover's subject) to confirm it ran.`
    return `Queued one-way handover into ${target} (waiting behind its active turn and not yet accepted; do not resend or open another --chat new; no reply will come back to this chat).${item}`
  }
  if (input.pending) {
    const item = input.itemTransferUncertain
      ? ` Could not confirm whether item #${input.itemTransferUncertain.number} transferred (${input.itemTransferUncertain.reason}). Confirm this handover (matching its subject) ran in \`${readCmd}\` and check \`orca bot item show ${input.itemTransferUncertain.number}\` before taking any action; do not resend or blindly reassign before checking.`
      : input.itemNotTransferred
        ? ` Item #${input.itemNotTransferred.number} ownership is unchanged and will not transfer automatically when accepted; confirm this handover (matching its subject) ran in \`${readCmd}\` and check \`orca bot item show ${input.itemNotTransferred.number}\` before reassigning separately, or leave item ownership unchanged until the receiving chat or an authorized operator confirms receipt.`
        : ` Inspect \`${readCmd}\` (matching this handover's subject) to confirm it ran.`
    return `Handover to ${target} is still pending acceptance (do not resend or open another --chat new; no reply will come back to this chat).${item}`
  }
  const delivery = `Handed over to ${target} (one-way; no reply will come back to this chat).`
  if (input.transferredItemNumber !== undefined) {
    return `${delivery} Item #${input.transferredItemNumber} is now owned by that chat.`
  }
  if (input.itemTransferUncertain) {
    return `${delivery} Warning: could not confirm whether item #${input.itemTransferUncertain.number} transferred (${input.itemTransferUncertain.reason}). The target chat already received the handover turn; check \`orca bot item show ${input.itemTransferUncertain.number}\` before taking any action (or retry with the same \`--retry-request\` ID once available). Do not resend the handover, open another --chat new, or blindly reassign before checking.`
  }
  if (input.itemNotTransferred) {
    return `${delivery} Warning: item #${input.itemNotTransferred.number} was not transferred (${input.itemNotTransferred.reason}). The target chat already received the handover turn; do not resend or open another --chat new.`
  }
  return delivery
}
