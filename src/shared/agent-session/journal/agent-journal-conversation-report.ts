import { readAutomationRunMessage } from '../../automations/automation-run-message'
import { orchestrationMailNotice } from './agent-session-message-source'
import type { AgentJournalRenderItem } from './agent-session-journal-types'

/** External conversation binding facts captured from the host for audience-matched mail steering. */
export type JournalConversationBinding = {
  source: string
  externalId: string
  /** Shared home chat linked to a conversation: mail stays out of DM turns, joins Orca turns. */
  sharedHomeChat: boolean
  /** True while a live connector delivery or mirrored owner message owns the running turn. */
  deliveredOrMirrored: boolean
}

/** Whether queued mail may join a running turn: unconditionally, never, or only for one audience. */
export type JournalMailJoinsTurn = boolean | 'conversation' | 'orca'

/** Whether a journal message is mail finishing the linked external conversation's own ask. */
export function isJournalConversationReport(body: AgentJournalRenderItem['body']): boolean {
  if (body.kind !== 'message') {
    return false
  }
  if (
    body.origin === 'automation-run' &&
    readAutomationRunMessage(body.automationRun)?.toConversation
  ) {
    return true
  }
  const notice = orchestrationMailNotice(body.from)
  const senders = body.from?.senders ?? []
  return Boolean(
    notice &&
    senders.length > 0 &&
    senders.every(
      (sender) =>
        sender.toConversation && (sender.relation !== 'worker' || notice.mailbox.startsWith('run:'))
    )
  )
}

/** Whether the running turn's opening message belongs to the bound external conversation. */
export function openerOwnedByConversation(
  binding: JournalConversationBinding,
  opener: AgentJournalRenderItem | null
): boolean {
  if (binding.deliveredOrMirrored) {
    return true
  }
  const body = opener?.body
  if (body?.kind !== 'message') {
    return false
  }
  const from = body.connectorConversation
  if (from && from.source === binding.source && from.externalId === binding.externalId) {
    return true
  }
  if (
    body.connectorClaim?.origin.some(
      (stamp) =>
        stamp.conversation.source === binding.source &&
        stamp.conversation.externalId === binding.externalId
    )
  ) {
    return true
  }
  return !binding.sharedHomeChat && isJournalConversationReport(body)
}

/** Derive which queued mail audience may join a running turn in a bound chat. */
export function resolveJournalMailJoinsTurn(
  mailJoinsTurn: boolean,
  binding: JournalConversationBinding | undefined,
  readOpener: () => AgentJournalRenderItem | null
): JournalMailJoinsTurn {
  if (!mailJoinsTurn || !binding) {
    return mailJoinsTurn
  }
  const conversationTurn =
    binding.deliveredOrMirrored || openerOwnedByConversation(binding, readOpener())
  if (binding.sharedHomeChat) {
    return !conversationTurn
  }
  return conversationTurn ? 'conversation' : 'orca'
}
