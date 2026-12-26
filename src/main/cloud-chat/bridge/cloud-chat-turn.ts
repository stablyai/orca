/** One message sent to a vendor's cloud, and how its CLI reports back. */
export type CloudChatTurnInput = {
  /** The cloud conversation to continue; null starts one. */
  threadId: string | null
  text: string
  /** The cloud conversation exists from here on, even if this turn fails later. */
  onThread(threadId: string): void
  onMessage(message: { id: string; text: string }): void
}

export type CloudChatTurnEnd = 'completed' | 'stopped'

export type CloudChatTurn = {
  /** Rejects with a `CloudChatTurnError` when the turn failed or its outcome is unknown. */
  ended: Promise<CloudChatTurnEnd>
  /** Asks the vendor to stop the cloud turn; `ended` settles once its CLI answered. */
  stop(): void
}

export type StartCloudChatTurn = (input: CloudChatTurnInput) => CloudChatTurn

export type CloudChatTurnErrorKind = 'failed' | 'busy' | 'signed-out'

export class CloudChatTurnError extends Error {
  constructor(
    readonly kind: CloudChatTurnErrorKind,
    message: string
  ) {
    super(message)
    this.name = 'CloudChatTurnError'
  }
}
