// Adapter-neutral capability declarations (design section 3.3 field names) for conformance checks.
// Every false/none/null flag documents the vendor or platform rule so gaps cannot hide behind flags.

export type AdapterId = 'lark' | 'telegram' | 'imessage'

export type ChatCapabilities = {
  buttons: boolean
  edit: boolean
  remove: boolean
  reactions: 'none' | 'add' | 'add-remove'
  typing: boolean
  threads: 'native' | 'reply-chain' | 'none'
  dmThreads: boolean
  groups: boolean
  ephemeral: boolean
  mentions: 'id' | 'username' | 'none'
  hearsBots: boolean
  postFirst: boolean
  fileIn: { maxBytes: number } | null
  fileOut: boolean
  sendIdempotency: 'key' | 'search' | 'none'
  textLimit: number
  commandMenu: boolean
  holdsOffline: 'platform' | 'cloud' | 'none'
  /** False when the connector reads a single local database with no remote consumer that can steal events. */
  remoteConsumer: boolean
}

export type CapabilityNeed =
  | 'buttons'
  | 'no-buttons'
  | 'edit'
  | 'remove'
  | 'groups'
  | 'threads'
  | 'reactions-add'
  | 'reactions-remove'
  | 'hearsBots'
  | 'fileIn'
  | 'fileOut'
  | 'remoteConsumer'

const MAX_DESKTOP_FILE_BYTES = 20 * 1024 * 1024

export const DESKTOP_CAPABILITIES: Record<AdapterId, ChatCapabilities> = {
  lark: {
    buttons: true,
    edit: true,
    remove: true,
    // Feishu IM v1 supports adding and deleting reactions; desktop only adds today (tracked as gap).
    reactions: 'add-remove',
    // Feishu Open API has no typing indicator endpoint (not checked).
    typing: false,
    threads: 'native',
    // Feishu DMs run as one p2p chat without native DM threads.
    dmThreads: false,
    groups: true,
    // Feishu ephemeral cards exist in the API but are not checked or used today; rate-limited public notice instead.
    ephemeral: false,
    mentions: 'id',
    // Feishu supports bot-to-bot with the group_at_msg / include_bot scope (tracked as gap until step 11).
    hearsBots: true,
    postFirst: true,
    fileIn: { maxBytes: MAX_DESKTOP_FILE_BYTES },
    fileOut: true,
    sendIdempotency: 'key',
    textLimit: 24_576,
    commandMenu: true,
    // Feishu long-connection pushes require a 3 s ACK; offline retention when closed is not verified.
    holdsOffline: 'none',
    remoteConsumer: true
  },
  telegram: {
    buttons: true,
    edit: true,
    remove: true,
    // Telegram setMessageReaction supports setting and clearing reactions; desktop only adds today (tracked as gap).
    reactions: 'add-remove',
    typing: true,
    threads: 'reply-chain',
    dmThreads: true,
    groups: true,
    // Telegram Bot API has no ephemeral group messages; rate-limited public notice instead.
    ephemeral: false,
    mentions: 'username',
    // Platform rule: "bots will not be able to see messages from other bots regardless of mode" (core.telegram.org/bots/faq).
    hearsBots: false,
    postFirst: true,
    // Platform rule: "bots can download files of up to 20MB in size" (core.telegram.org/bots/api).
    fileIn: { maxBytes: MAX_DESKTOP_FILE_BYTES },
    fileOut: true,
    // Telegram Bot API has no message send idempotency key.
    sendIdempotency: 'none',
    textLimit: 4_096,
    commandMenu: true,
    holdsOffline: 'platform',
    remoteConsumer: true
  },
  imessage: {
    // Platform rule: Messages.app scripting dictionary (`sdef /System/Applications/Messages.app`) exposes only `send`.
    buttons: false,
    // Platform rule: Messages.app scripting dictionary exposes no edit operation.
    edit: false,
    // Platform rule: Messages.app scripting dictionary exposes no delete/unsend operation.
    remove: false,
    // Platform rule: Messages.app scripting dictionary exposes no reaction/tapback operation.
    reactions: 'none',
    // Platform rule: Messages.app scripting dictionary exposes no typing indicator operation.
    typing: false,
    // Platform rule: Messages.app scripting dictionary exposes no threaded reply operation.
    threads: 'none',
    // Platform rule: no threads in Messages.app AppleScript API.
    dmThreads: false,
    // Product boundary: iMessage connector restricts to a verified 1:1 owner chat (verified-chat.ts).
    groups: false,
    // Platform rule: Messages.app has no ephemeral message operation.
    ephemeral: false,
    // Platform rule: 1:1 AppleScript `send` has no mention target syntax.
    mentions: 'none',
    // Platform rule: no bot accounts participate in 1:1 iMessage self-chat.
    hearsBots: false,
    postFirst: true,
    // Local chat.db stores attachments; skipped by our query in chat-db-reader.ts (tracked as gap).
    fileIn: { maxBytes: MAX_DESKTOP_FILE_BYTES },
    fileOut: true,
    sendIdempotency: 'key',
    textLimit: 4_096,
    // Platform rule: Messages.app has no bot slash command menu.
    commandMenu: false,
    holdsOffline: 'platform',
    // Platform boundary: reads local macOS chat.db on one machine; no second remote consumer can steal events (matrix row 33 n/a).
    remoteConsumer: false
  }
}

export function satisfiesNeed(can: ChatCapabilities, need: CapabilityNeed): boolean {
  switch (need) {
    case 'buttons':
      return can.buttons
    case 'no-buttons':
      return !can.buttons
    case 'edit':
      return can.edit
    case 'remove':
      return can.remove
    case 'groups':
      return can.groups
    case 'threads':
      return can.threads !== 'none'
    case 'reactions-add':
      return can.reactions !== 'none'
    case 'reactions-remove':
      return can.reactions === 'add-remove'
    case 'hearsBots':
      return can.hearsBots
    case 'fileIn':
      return can.fileIn !== null
    case 'fileOut':
      return can.fileOut
    case 'remoteConsumer':
      return can.remoteConsumer
  }
}

export function missingCapabilities(
  can: ChatCapabilities,
  needs: readonly CapabilityNeed[] | undefined
): CapabilityNeed[] {
  if (!needs || needs.length === 0) {
    return []
  }
  return needs.filter((need) => !satisfiesNeed(can, need))
}
