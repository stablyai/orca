export type NativeChatOptimisticSendOutcome = {
  /** The host refused the write: mark the echo "Message not sent". */
  reject: (pendingId: string) => void
  /** Rejected, but its Enter left: never say "not sent" unless a refusal follows. */
  rejectUncertain: (pendingId: string) => void
  /** The write acknowledgment was lost: hold the echo, then flag it unconfirmed. */
  holdUnconfirmed: (pendingId: string, showNotice: boolean) => void
  /** A server never confirmed the whole message: wait for its row, then say so. */
  holdUnanswered: (pendingId: string) => void
  /** The send was cut short before Enter: move its text and images back to the message box. */
  returnToComposer: (pendingId: string) => void
}
