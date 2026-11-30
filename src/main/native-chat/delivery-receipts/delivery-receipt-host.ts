import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { DeliveryReceiptSigner } from './delivery-receipt-signer'

let signer: DeliveryReceiptSigner | null | undefined

function hostSigner(): DeliveryReceiptSigner | null {
  signer ??= hasAppEnvironment()
    ? new DeliveryReceiptSigner(getAppEnvironment().getPath('userData'))
    : null
  return signer
}

/**
 * Sign one delivery for a chat whose agent runs on this computer, where its hooks can read this
 * Orca's receipts; an SSH or WSL chat's agent cannot, so it gets none. A receipt that cannot be
 * written leaves the message unsigned and never holds up its delivery.
 */
export async function recordStructuredDelivery(
  chat: { sessionId: string; record: () => AgentSessionRecord | null },
  messageId: string,
  sentAt: number,
  body: AgentJournalMessageItem
): Promise<void> {
  const location = chat.record()?.location
  if (location?.executionHostId !== LOCAL_EXECUTION_HOST_ID || location.wslDistro !== null) {
    return
  }
  try {
    await hostSigner()?.write({ recipientChatId: chat.sessionId, messageId, sentAt, body })
  } catch (error) {
    console.warn(
      '[delivery-receipts] could not write a receipt:',
      error instanceof Error ? error.name : 'Error'
    )
  }
}

/** A fresh admission prepares its body again just before the provider gets it; sign that body. */
export function withDeliveryReceipt(
  chat: { sessionId: string; record: () => AgentSessionRecord | null },
  messageId: string,
  sentAt: number,
  prepare: (fence: number) => Promise<AgentJournalMessageItem>
): (fence: number) => Promise<AgentJournalMessageItem> {
  return async (fence) => {
    const body = await prepare(fence)
    await recordStructuredDelivery(chat, messageId, sentAt, body)
    return body
  }
}
