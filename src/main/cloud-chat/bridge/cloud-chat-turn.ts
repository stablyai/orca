/** One message sent to a vendor's cloud, and how its CLI reports back. */
export type CloudChatTurnInput = {
  /** The cloud conversation to continue; null starts one. */
  threadId: string | null
  /** How far that conversation was already shown, for a vendor that is asked for news. */
  readTo: string | null
  /** The cloud may still work on an earlier message, whose turn was not seen to its end. */
  unsettled: boolean
  text: string
  /** The cloud conversation exists from here on, even if this turn fails later. */
  onThread(threadId: string): void
  onRead(readTo: string): void
  onMessage(message: { id: string; text: string }): void
  onTool(tool: CloudChatTool & { id: string }): void
}

/** Something the agent did in the cloud, already done when it is shown. */
export type CloudChatTool = {
  title: string
  kind: 'read' | 'edit' | 'search' | 'execute' | 'fetch' | 'other'
  input: Record<string, unknown>
}

/** `unread`: the message arrived, but the agent has not got to it yet. `question`: the agent waits for
 *  an answer that only the vendor's own page takes. */
export type CloudChatTurnEnd = 'completed' | 'stopped' | 'unread' | 'question'

export type CloudChatTurn = {
  /** Rejects with a `CloudChatTurnError` when the turn failed or its outcome is unknown. */
  ended: Promise<CloudChatTurnEnd>
  /** Asks the vendor to stop the cloud turn; `ended` settles once its CLI answered. */
  stop(): void
}

export type StartCloudChatTurn = (input: CloudChatTurnInput) => CloudChatTurn

export type CloudChatTurnErrorKind = 'failed' | 'busy' | 'signed-out' | 'usage-limit'

/** How the vendors' CLIs word a spent plan; spaces may be missing from text drawn in a terminal. */
export function saysUsageLimit(text: string): boolean {
  return /usage\s*limit|(?:hit|reached)\s*your[\w\s-]{0,30}limit/i.test(text)
}

export class CloudChatTurnError extends Error {
  constructor(
    readonly kind: CloudChatTurnErrorKind,
    message: string
  ) {
    super(message)
    this.name = 'CloudChatTurnError'
  }
}
