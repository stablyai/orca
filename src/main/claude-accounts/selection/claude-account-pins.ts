/** A Claude account a workspace's chats run under regardless of the host selection; `accountId`
 *  null is the System default. Absent means the chat follows the host selection. */
export type ClaudeAccountPin = { accountId: string | null }

/** Value a bot stores to pin the System default rather than a saved account. */
export const CLAUDE_ACCOUNT_PIN_SYSTEM = 'system'

type ClaudeAccountPinSource = (workspaceId: string) => ClaudeAccountPin | undefined

let pinSource: ClaudeAccountPinSource | undefined

/** Installed by the bots runtime: a bot's home workspace carries its pinned account. */
export function setClaudeAccountPinSource(source: ClaudeAccountPinSource | undefined): void {
  pinSource = source
}

export function claudeAccountPinForWorkspace(
  workspaceId: string | null | undefined
): ClaudeAccountPin | undefined {
  if (!workspaceId || !pinSource) {
    return undefined
  }
  try {
    return pinSource(workspaceId)
  } catch (error) {
    console.warn('[claude-profile] Could not read the pinned Claude account:', error)
    return undefined
  }
}

export function claudeAccountPinFromStored(
  stored: string | undefined
): ClaudeAccountPin | undefined {
  if (!stored) {
    return undefined
  }
  return { accountId: stored === CLAUDE_ACCOUNT_PIN_SYSTEM ? null : stored }
}
