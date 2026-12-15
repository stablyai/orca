import type { Bot } from '../../shared/bot-types'
import {
  claudeAccountPinFromStored,
  setClaudeAccountPinSource
} from '../claude-accounts/selection/claude-account-pins'
import { resolvePinnedClaudeAccountHome } from '../runtime/agent-session/environment/structured-agent-account-home'

/** A bot's home workspace pins the Claude account its chats launch under. */
export function installBotClaudeAccountPins(byHome: (workspaceId: string) => Bot | null): void {
  setClaudeAccountPinSource((workspaceId) =>
    claudeAccountPinFromStored(byHome(workspaceId)?.claudeAccountId)
  )
}

/** The Claude config folder a pinned bot's tools live in; null when it follows the selection. */
export function botPinnedClaudeHome(
  bot: Pick<Bot, 'claudeAccountId'> | undefined,
  agent: string
): Promise<string | null> {
  return resolvePinnedClaudeAccountHome(claudeAccountPinFromStored(bot?.claudeAccountId), agent)
}
