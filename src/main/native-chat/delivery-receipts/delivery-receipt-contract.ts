import { join } from 'node:path'

/**
 * A delivery receipt is what Orca signs for each message it hands a chat's agent, written outside
 * the prompt so a hook can tell who sent it without trusting the text. The hook hashes the prompt,
 * opens `<receipts>/<its ORCA_AGENT_SESSION_ID>/<hash>.json`, and checks it with the public key.
 */
export const DELIVERY_RECEIPT_VERSION = 1
export const DELIVERY_RECEIPT_LIFETIME_MS = 10 * 60_000
export const DELIVERY_RECEIPTS_DIR = 'delivery-receipts'
export const DELIVERY_RECEIPT_PUBLIC_KEY_FILE = 'public-key.pem'

/** Who handed Orca the message. Only `owner` is the person at this Orca, or their own paired device. */
export type DeliverySenderKind =
  | 'owner'
  /** A paired device whose account Orca could not match to its own. */
  | 'paired-device'
  | 'bot'
  | 'worker'
  /** Another agent: a coordinator, a peer chat, or one using the orca CLI. */
  | 'agent'
  | 'automation'
  /** A person in a connected Slack, GitHub or Linear conversation. */
  | 'connector'
  /** Orca's own turn, such as a new bot's first message. */
  | 'orca'
  | 'unknown'

export type DeliverySender = {
  kind: DeliverySenderKind
  name: string | null
  /** The sender's Orca mailbox address, connector user id or automation run id. */
  id: string | null
  /** The sending chat's Orca session id, when the sender is a chat. */
  chatId: string | null
  /** The paired computer the mail came from; null for this Orca's own senders. */
  host: string | null
}

export type DeliveryReceiptPayload = {
  v: typeof DELIVERY_RECEIPT_VERSION
  /** Single use: a verifier rejects an id it has already accepted. */
  messageId: string
  sentAt: number
  deliveredAt: number
  expiresAt: number
  sender: DeliverySender
  recipientChatId: string
  /** `chat` for a typed message, `task` for a Dispatch, else the orchestration mail type. */
  messageType: string
  /** SHA-256 (hex) of the delivered text: its non-empty text blocks joined by `\n`, as
   *  `claudeDispatchMessageContent` joins them into the one text block Claude is sent. */
  textSha256: string
  keyId: string
}

/** `payload` is base64url of the exact JSON bytes signed, so no verifier re-serializes it. */
export type DeliveryReceiptFile = {
  payload: string
  signature: string
}

export function deliveryReceiptsRoot(userDataPath: string): string {
  return join(userDataPath, DELIVERY_RECEIPTS_DIR)
}

export function deliveryReceiptPath(
  userDataPath: string,
  recipientChatId: string,
  textSha256: string
): string {
  return join(deliveryReceiptsRoot(userDataPath), recipientChatId, `${textSha256}.json`)
}

export function deliveryReceiptPublicKeyPath(userDataPath: string): string {
  return join(deliveryReceiptsRoot(userDataPath), DELIVERY_RECEIPT_PUBLIC_KEY_FILE)
}
