import { botSharePersonName } from '../../../../../shared/bots/bot-home-of'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey
} from '../../../../../shared/workspace/identity/person-workspace-key'
import { useBotForWorkspace } from '../bot-workspace'

/** The teammate whose own workspace this is, by their share's name; null for any other workspace. */
export function useViewedTeammateName(workspaceId: string): string | null {
  const bot = useBotForWorkspace(
    isPersonWorkspaceKey(workspaceId) ? homeOfPersonWorkspace(workspaceId) : null
  )
  const accountId = parsePersonWorkspaceKey(workspaceId)?.accountId
  return bot && accountId ? botSharePersonName(bot, accountId) : null
}
