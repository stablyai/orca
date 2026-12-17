import type { NativeChatPtySubmissionOutcome } from '../send/native-chat-pty-send-queue'

export type NativeChatOptimisticSendOutcome = {
  /** The host refused the write: mark the echo "Message not sent". */
  reject: (pendingId: string) => void
  /** The write acknowledgment was lost: hold the echo, then flag it unconfirmed. */
  holdUnconfirmed: (pendingId: string) => void
}

const inFlight = new Set<string>()

export function hasPendingChatOutcome(id: string): boolean {
  return inFlight.has(id)
}

export async function settleChatEcho(
  id: string,
  outcome: Promise<NativeChatPtySubmissionOutcome>,
  delivery: NativeChatOptimisticSendOutcome
): Promise<void> {
  inFlight.add(id)
  try {
    const result = await outcome
    if (result === 'not-submitted') {
      delivery.reject(id)
    } else if (result === 'uncertain') {
      delivery.holdUnconfirmed(id)
    }
  } finally {
    inFlight.delete(id)
  }
}
