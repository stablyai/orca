/** A Claude account a chat runs under whatever the host selection is; `accountId` null is the
 *  System default. Absent means the chat follows the host selection. */
export type ClaudeAccountPin = { accountId: string | null }

/** Stored in place of a saved account's id to choose the System default. */
export const CLAUDE_CHAT_ACCOUNT_SYSTEM = 'system'

/** What a chat stores as its account: its own once it has started, else its project's default.
 *  A started chat without one keeps following the host selection, as it always did. */
export function claudeChatAccountChoice(chat: {
  account?: string
  started: boolean
  projectDefault?: string
}): string | undefined {
  return chat.account ?? (chat.started ? undefined : chat.projectDefault)
}

export function claudeAccountPinFromStored(
  stored: string | undefined
): ClaudeAccountPin | undefined {
  return stored ? { accountId: stored === CLAUDE_CHAT_ACCOUNT_SYSTEM ? null : stored } : undefined
}
