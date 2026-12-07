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
