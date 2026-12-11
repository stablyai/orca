// Which Claude account a chat is pinned to, whatever the host selects: a bot's own account.
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'

type ClaudeAccountPinLookup = (workspaceId: string) => string | null

let installed: ClaudeAccountPinLookup | undefined

/** Installed by the host that knows its bots; absent, no chat is pinned. */
export function installClaudeAccountPins(lookup: ClaudeAccountPinLookup | undefined): void {
  installed = lookup
}

/** The account a launch in `location` must run on; null follows the host selection. WSL chats
 *  keep their distro's selection: a pin names a host account folder. */
export function claudeAccountPinFor(
  location: Pick<AgentSessionExecutionLocation, 'workspaceId' | 'wslDistro'> | null | undefined
): string | null {
  if (!location || location.wslDistro) {
    return null
  }
  return installed?.(location.workspaceId) ?? null
}

type PinnableChat =
  | { provider: string; location: Pick<AgentSessionExecutionLocation, 'workspaceId' | 'wslDistro'> }
  | null
  | undefined

/** The bot account a Claude chat is pinned to, or null for any other chat. */
export function claudeChatPin(record: PinnableChat): string | null {
  return record?.provider === 'claude' ? claudeAccountPinFor(record.location) : null
}

/** A Claude chat pinned to a bot's account: host-account switching and its readings never apply. */
export function isPinnedClaudeChat(record: PinnableChat): boolean {
  return claudeChatPin(record) !== null
}
